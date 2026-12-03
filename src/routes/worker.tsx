import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { createRouteMeta } from "@/lib/route-meta";
import { useState, useEffect, useRef, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  Truck,
  MapPin,
  CheckCircle2,
  ScanFace,
  Camera,
  Loader2,
  ChevronRight,
  SwitchCamera,
  Calendar,
  Search,
  Users,
} from "lucide-react";

import {
  getEmployees,
  getSettings,
  upsertAttendance,
  getAttendanceForDate,
  getAttendance,
  upsertEmployee,
  fetchAttendanceForMonth,
  todayString,
  newId,
  normalizeDate,
  useCloudSync,
  hydrate,
  waitForInitialHydration,
  type Employee,
} from "@/lib/store";
import { captureStableDescriptor, loadModels, identifyLive } from "@/lib/face-recognition";

import {
  getCurrentPosition,
  getLastKnownPosition,
  hasOfficeLocation,
  isWithinFence,
  warmupLocation,
} from "@/lib/location";

type Step = "scan" | "locating" | "face-camera" | "face-enrollcamera" | "confirm" | "done";

export const Route = createFileRoute("/worker")({
  head: () => ({
    meta: createRouteMeta(
      "Worker Attendance | Tempo Track Pay",
      "Workers can mark attendance by face scan and review their recent attendance records.",
    ),
  }),
  component: WorkerPage,
});

function WorkerPage() {
  const syncVersion = useCloudSync(); // pull latest employees & attendance from cloud
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>("scan");
  const [identified, setIdentified] = useState<Employee | null>(null);
  const [loading, setLoading] = useState(false);
  const [enrollCandidate, setEnrollCandidate] = useState<Employee | null>(null);
  // GPS status — never hides scan/lookup buttons; only gates adding new attendance when location is configured
  const [gpsStatus, setGpsStatus] = useState<"checking" | "ok" | "denied" | "outside">("ok");
  const [outsideLabel, setOutsideLabel] = useState("");
  const [gpsBlockModal, setGpsBlockModal] = useState<"denied" | "outside" | null>(null);
  const [attendanceAdded, setAttendanceAdded] = useState(true);
  // No-match popup state
  const [showNoMatchPopup, setShowNoMatchPopup] = useState(false);
  const [noMatchMode, setNoMatchMode] = useState<"choose" | "enroll-select" | null>(null);
  const [noMatchReason, setNoMatchReason] = useState("");
  const [facing, setFacing] = useState<"user" | "environment">("user");
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number } | null>(null);
  // bumped every time a fresh camera stream is opened → forces re-attach
  const [camKey, setCamKey] = useState(0);
  const [matchInfo, setMatchInfo] = useState<{ distance: number; margin: number } | null>(null);

  // Monthly attendance count shown on done screen
  const [monthCount, setMonthCount] = useState<{ present: number; total: number } | null>(null);
  const [showMonthDetail, setShowMonthDetail] = useState(false);
  const [showWorkerLookup, setShowWorkerLookup] = useState(false);
  const [lookupSearch, setLookupSearch] = useState("");
  const [blockedEmp, setBlockedEmp] = useState<Employee | null>(null);
  const [mounted, setMounted] = useState(false);

  const [countdown, setCountdown] = useState<number | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const settings = getSettings();
  const officeLocation = settings.office_location;
  const locationEnabled = hasOfficeLocation(officeLocation);
  const locLat = officeLocation?.lat ?? null;
  const locLng = officeLocation?.lng ?? null;
  const locRadius = officeLocation?.radius_meters ?? null;

  const getTargetMonthPrefix = () => {
    const s = getSettings();
    if (s.selected_month && /^\d{4}-\d{2}$/.test(s.selected_month)) {
      return s.selected_month;
    }
    return todayString().slice(0, 7);
  };

  // Non-blocking GPS check — only checks when office location coordinates are configured.
  const checkGps = useCallback(async (): Promise<"ok" | "denied" | "outside"> => {
    const s = getSettings();
    if (!hasOfficeLocation(s.office_location)) {
      setOutsideLabel("");
      setGpsStatus("ok");
      return "ok";
    }
    setGpsStatus("checking");
    try {
      const pos = await getCurrentPosition();
      const ok = isWithinFence(pos, s.office_location, s.office_location.radius_meters);
      if (!ok) {
        setOutsideLabel(s.office_location.label);
        setGpsStatus("outside");
        return "outside";
      }
      setOutsideLabel("");
      setGpsStatus("ok");
      return "ok";
    } catch {
      setGpsStatus("denied");
      return "denied";
    }
  }, []);

  useEffect(() => {
    setMounted(true);
    loadModels().catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.race([
      waitForInitialHydration().catch(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000)),
    ]).then(() => {
      if (cancelled) return;
      if (hasOfficeLocation(getSettings().office_location)) {
        warmupLocation();
        void checkGps();
      } else {
        setOutsideLabel("");
        setGpsStatus("ok");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [checkGps, locLat, locLng, locRadius]);

  // Attach stream to video element when a camera step opens (or a fresh stream arrives)
  useEffect(() => {
    if (step !== "face-camera" && step !== "face-enrollcamera") return;
    let tries = 0;
    const tryAttach = () => {
      tries += 1;
      const v = videoRef.current;
      const s = streamRef.current;
      if (v && s) {
        if (v.srcObject !== s) v.srcObject = s;
        v.play().catch(() => {});
        if (v.videoWidth > 0) return true;
      }
      return false;
    };
    if (tryAttach()) return;
    const iv = setInterval(() => {
      if (tryAttach() || tries > 20) clearInterval(iv);
    }, 200);
    return () => clearInterval(iv);
  }, [step, camKey]);

  const stopCountdown = useCallback(() => {
    if (countdownRef.current) {
      clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
    setCountdown(null);
  }, []);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  useEffect(
    () => () => {
      stopCamera();
      stopCountdown();
    },
    [stopCamera, stopCountdown],
  );

  // No auto-capture — the user taps the Scan / Register button to take a
  // photo. Just clear any lingering countdown when the step changes.
  useEffect(() => {
    stopCountdown();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, camKey]);

  const openCamera = async (face: "user" | "environment" = facing): Promise<MediaStream | null> => {
    // Always release any previous stream first — some devices refuse a second
    // getUserMedia while the old track is still live (black screen on retry).
    stopCamera();
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      toast.error("Is device/browser mein camera support nahi hai. HTTPS browser use karein.");
      return null;
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: { facingMode: face, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
    } catch {
      // Fallback: some devices reject exact facingMode/resolution combos
      try {
        return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      } catch {
        toast.error("Camera access nahi mila. Browser mein permission allow karein.");
        return null;
      }
    }
  };

  const flipCamera = async () => {
    const next = facing === "user" ? "environment" : "user";
    stopCountdown();
    stopCamera();
    setFacing(next);
    const stream = await openCamera(next);
    if (!stream) return;
    streamRef.current = stream;
    setCamKey((k) => k + 1);
  };

  // ── FACE SCAN (identify) ─────────────────────────────────────────────────

  const handleFaceScan = async () => {
    setLoading(true);
    setShowNoMatchPopup(false);
    setNoMatchMode(null);
    setGpsBlockModal(null);
    setIdentified(null);
    setMatchInfo(null);

    try {
      // Never block indefinitely on cloud hydration
      await Promise.race([
        waitForInitialHydration().catch(() => false),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
      ]);

      const s = getSettings();
      const hasLocation = hasOfficeLocation(s.office_location);

      // Only check GPS when office location coordinates are configured.
      // When no GPS location is added, face scan opens directly and shows
      // the worker's selected month attendance (without adding new attendance).
      const [stream, gpsResult] = await Promise.all([
        openCamera(),
        hasLocation ? checkGps() : Promise.resolve("ok" as const),
      ]);

      if (!stream) {
        return;
      }

      if (hasLocation && gpsResult !== "ok") {
        // GPS failed/outside when location is enforced — discard stream and show non-trapping GPS prompt
        stream.getTracks().forEach((t) => t.stop());
        setGpsBlockModal(gpsResult);
        return;
      }

      if (!hasLocation) setGpsStatus("ok");

      streamRef.current = stream;
      setCamKey((k) => k + 1);
      setStep("face-camera");
    } finally {
      setLoading(false);
    }
  };

  const failScan = (reason: string) => {
    stopCamera();
    setStep("scan");
    setNoMatchReason(reason);
    setShowNoMatchPopup(true);
    setNoMatchMode("choose");
  };

  const captureFaceAndIdentify = async () => {
    if (!videoRef.current) return;
    stopCountdown();
    setLoading(true);
    setScanProgress({ done: 0, total: 2 });
    try {
      await loadModels();
      const emps = getEmployees().filter(
        (e) => e.active && Array.isArray(e.face_descriptor) && e.face_descriptor.length > 0,
      );
      const candidates = emps.map((e) => ({ id: e.id, descriptor: e.face_descriptor! }));

      const res = await identifyLive(videoRef.current, candidates, {
        maxSamples: 6,
        onProgress: (done, total) => setScanProgress({ done, total }),
      });

      if (!res.ok) {
        failScan(
          res.reason === "ambiguous"
            ? "Do workers ka face milta-julta laga — safety ke liye attendance nahi lagayi. Dobara scan karein."
            : res.reason === "no-face-data"
              ? "Kisi worker ka face register nahi hai."
              : res.reason === "no-face"
                ? "Chehra nahi dikh raha. Achchi roshni mein seedha camera ki taraf dekhein."
                : "Aapka face match nahi hua. Agar aapka face register nahi hai to pehle register karein.",
        );
        return;
      }

      const emp = getEmployees().find((e) => e.id === res.id)!;
      stopCamera();
      setIdentified(emp);
      // No name-confirmation screen — mark attendance directly and show
      // the present-day count on the done screen.
      await markAttendance(emp);
    } catch (e) {
      toast.error("Face scan error: " + (e as Error).message);
      setStep("scan");
    } finally {
      setLoading(false);
      setScanProgress(null);
    }
  };

  // ── ENROLL FACE ──────────────────────────────────────────────────────────

  const startFaceEnroll = async (emp: Employee) => {
    // Block re-enrollment from the worker screen if a descriptor already exists.
    // Only first-time registration (no descriptor) is permitted here.
    // If the face is already on file, the worker must retry scanning or ask admin.
    if (emp.face_descriptor && emp.face_descriptor.length > 0) {
      toast.error(
        `${emp.full_name} ka face pehle se register hai. Scan dobara try karein ya admin se milein.`,
      );
      return;
    }
    setEnrollCandidate(emp);
    setShowNoMatchPopup(false);
    setNoMatchMode(null);
    setLoading(true);
    setStep("scan");
    const stream = await openCamera();
    if (!stream) {
      setLoading(false);
      return;
    }
    streamRef.current = stream;
    setCamKey((k) => k + 1);
    setLoading(false);
    setStep("face-enrollcamera");
  };

  const captureEnrollFace = async () => {
    if (!videoRef.current || !enrollCandidate) return;
    // Guard: should never reach here if the employee already has a descriptor
    // (startFaceEnroll blocks that path), but check defensively.
    if (enrollCandidate.face_descriptor && enrollCandidate.face_descriptor.length > 0) {
      toast.error("Is worker ka face pehle se registered hai. Admin se sampark karein.");
      stopCamera();
      setStep("scan");
      return;
    }
    stopCountdown();
    setLoading(true);
    setScanProgress({ done: 0, total: 3 });
    try {
      await loadModels();
      const descriptor = await captureStableDescriptor(videoRef.current, 3, (done, total) =>
        setScanProgress({ done, total }),
      );
      if (!descriptor) {
        toast.error("Chehra nahi dikh raha. Seedha camera ki taraf dekhein.");
        return;
      }
      const updated: Employee = {
        ...enrollCandidate,
        face_descriptor: Array.from(descriptor),
      };
      await upsertEmployee(updated);
      stopCamera();
      setIdentified(updated);
      toast.success("✅ Face register ho gaya!");
      await markAttendance(updated);
    } catch (e) {
      toast.error("Enroll error: " + (e as Error).message);
    } finally {
      setLoading(false);
      setScanProgress(null);
    }
  };

  const computeMonthCount = (empId: string, monthPrefix: string) => {
    const [y, m] = monthPrefix.split("-").map(Number);
    const daysInMonth = new Date(y, m, 0).getDate();
    const allAtt = getAttendance();
    const presentDates = new Set(
      allAtt
        .filter(
          (r) =>
            r.employee_id === empId &&
            normalizeDate(r.date).startsWith(monthPrefix) &&
            (r.status === "present" || r.status === "late"),
        )
        .map((r) => normalizeDate(r.date)),
    );
    setMonthCount({ present: presentDates.size, total: daysInMonth });
  };

  // ── MARK ATTENDANCE (or View-Only when GPS location is not configured) ───

  const markAttendance = async (emp: Employee) => {
    const monthPrefix = getTargetMonthPrefix();
    const s = getSettings();
    const hasLocation = hasOfficeLocation(s.office_location);

    // If GPS coordinates / office location are NOT configured in Settings:
    // Face scan still succeeds and shows the worker's selected month attendance,
    // ONLY new attendance is NOT added.
    if (!hasLocation) {
      await Promise.race([
        fetchAttendanceForMonth(monthPrefix).catch(() => false),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000)),
      ]);
      computeMonthCount(emp.id, monthPrefix);
      setAttendanceAdded(false);
      setStep("done");
      setShowMonthDetail(true);
      toast.info(`ℹ️ ${emp.full_name} — GPS location set nahi hai, nayi attendance add nahi hui.`);
      return;
    }

    const today = todayString();
    const now = new Date().toISOString();
    const existing = getAttendanceForDate(today).find((r) => r.employee_id === emp.id);
    // Admin ne aaj is worker ko ABSENT mark kiya ho to worker khud attendance nahi laga sakta.
    if (existing && existing.status === "absent" && existing.marked_by === "admin") {
      setBlockedEmp(emp);
      setStep("scan");
      return;
    }

    // Reuse recent GPS fix immediately (or try a fast 1.5s lookup) so marking never stalls
    let lat: number | undefined, lng: number | undefined, acc: number | undefined;
    const cachedPos = getLastKnownPosition();
    if (cachedPos) {
      lat = cachedPos.lat;
      lng = cachedPos.lng;
      acc = cachedPos.accuracy;
    } else {
      try {
        const p = await Promise.race([
          getCurrentPosition(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("GPS timeout")), 1500),
          ),
        ]);
        lat = p.lat;
        lng = p.lng;
        acc = p.accuracy;
      } catch {
        /* fall through — attendance still saves since GPS gate already passed */
      }
    }

    await upsertAttendance({
      id: existing?.id ?? newId(),
      employee_id: emp.id,
      date: today,
      shift: "morning",
      status: "present",
      in_time: existing?.in_time ?? now,
      out_time: now,
      location_ok: true,
      method: "face",
      marked_by: "worker",
      latitude: lat,
      longitude: lng,
      accuracy_meters: acc,
    });

    await Promise.race([
      fetchAttendanceForMonth(monthPrefix).catch(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
    ]);

    computeMonthCount(emp.id, monthPrefix);
    setAttendanceAdded(true);
    setStep("done");
    toast.success(`✅ ${emp.full_name} ki attendance mark ho gayi!`);
  };

  // Keep monthCount reactive to realtime / Supabase sync on worker screen
  useEffect(() => {
    if (identified && step === "done") {
      const monthPrefix = getTargetMonthPrefix();
      const [y, m] = monthPrefix.split("-").map(Number);
      const daysInMonth = new Date(y, m, 0).getDate();
      const allAtt = getAttendance();
      const presentDates = new Set(
        allAtt
          .filter(
            (r) =>
              r.employee_id === identified.id &&
              normalizeDate(r.date).startsWith(monthPrefix) &&
              (r.status === "present" || r.status === "late"),
          )
          .map((r) => normalizeDate(r.date)),
      );
      setMonthCount({ present: presentDates.size, total: daysInMonth });
    }
  }, [syncVersion, identified, step]);

  // ── MONTH DETAIL (date-wise 1/0 + salary) ────────────────────────────────
  const buildMonthDetail = (emp: Employee) => {
    const monthPrefix = getTargetMonthPrefix();
    const [y, m] = monthPrefix.split("-").map(Number);
    const daysInMonth = new Date(y, m, 0).getDate();
    const perDayBase = emp.monthly_salary > 0 ? emp.monthly_salary / daysInMonth : 0;
    const recs = getAttendance().filter(
      (r) => r.employee_id === emp.id && normalizeDate(r.date).startsWith(monthPrefix),
    );
    const byDate = new Map<string, (typeof recs)[0]>();
    for (const r of recs) {
      const normD = normalizeDate(r.date);
      const prev = byDate.get(normD);
      if (!prev || r.status === "present" || r.status === "late") {
        byDate.set(normD, r);
      }
    }
    const days: { date: string; day: number; value: 0 | 1; amount: number }[] = [];
    let presentDays = 0;
    let salary = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      const date = `${monthPrefix}-${String(d).padStart(2, "0")}`;
      const r = byDate.get(date);
      const present = !!r && (r.status === "present" || r.status === "late");
      const amount = present ? (r?.daily_salary_override ?? perDayBase) : 0;
      if (present) {
        presentDays += 1;
        salary += amount;
      }
      days.push({ date, day: d, value: present ? 1 : 0, amount });
    }
    return { days, presentDays, salary, daysInMonth, perDayBase };
  };

  // ── RESET ────────────────────────────────────────────────────────────────

  const reset = () => {
    stopCountdown();
    stopCamera();
    setStep("scan");
    setIdentified(null);
    setEnrollCandidate(null);
    setGpsBlockModal(null);
    setAttendanceAdded(true);
    setShowMonthDetail(false);
    setOutsideLabel("");
    if (hasOfficeLocation(getSettings().office_location)) {
      void checkGps();
    } else {
      setGpsStatus("ok");
    }
    setLoading(false);
    setShowNoMatchPopup(false);
    setNoMatchMode(null);
    setMatchInfo(null);
  };

  // ── MAIN RENDER ───────────────────────────────────────────────────────────

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-950 via-slate-900 to-slate-900 flex flex-col">
      {/* Header */}
      <header className="px-4 py-4 flex items-center justify-between border-b border-white/10">
        <div className="flex items-center gap-3">
          <div className="size-10 rounded-xl bg-primary flex items-center justify-center">
            <Truck className="size-5 text-white" />
          </div>
          <div>
            <div className="text-white font-bold text-lg">Transport Staff</div>
            <div className="text-white/50 text-xs" suppressHydrationWarning>
              {new Date().toLocaleDateString("en-IN", {
                weekday: "long",
                day: "numeric",
                month: "long",
              })}
            </div>
          </div>
        </div>
        <Button
          size="sm"
          variant="ghost"
          className="text-white/60 hover:text-white hover:bg-white/10 text-xs"
          onClick={() => navigate({ to: "/login" })}
        >
          Admin
        </Button>
      </header>

      <div className="flex-1 flex flex-col items-center justify-center p-4">
        {/* ── SCAN — main screen (ALWAYS accessible, never blocked by GPS) ── */}
        {step === "scan" && (
          <div className="w-full max-w-sm space-y-6">
            <div className="text-center">
              <h2 className="text-2xl font-bold text-white">Attendance Mark Karein</h2>
              <p className="text-white/50 text-sm mt-1">Face scan se identify ho</p>

              {mounted && locationEnabled && (
                <div className="mt-2 flex flex-col items-center gap-1.5">
                  {gpsStatus === "ok" && (
                    <div className="flex items-center gap-1 justify-center">
                      <MapPin className="size-3 text-green-400" />
                      <span className="text-xs text-green-400/80">
                        Location check active — {settings.office_location?.label}
                      </span>
                    </div>
                  )}
                  {gpsStatus === "checking" && (
                    <div className="flex items-center gap-1.5 justify-center text-xs text-yellow-300/80">
                      <Loader2 className="size-3 animate-spin" />
                      <span>GPS location check ho raha hai…</span>
                    </div>
                  )}
                  {(gpsStatus === "denied" || gpsStatus === "outside") && (
                    <div className="bg-red-500/15 border border-red-400/30 rounded-xl px-3 py-2 text-xs text-red-200 space-y-1.5 w-full">
                      <div className="flex items-center justify-center gap-1.5 font-medium">
                        <MapPin className="size-3.5 text-red-400 shrink-0" />
                        <span>
                          {gpsStatus === "outside"
                            ? `Aap ${outsideLabel} ke bahar hain`
                            : "GPS access allow karein (new attendance ke liye)"}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void checkGps()}
                        className="text-[11px] underline text-white/80 hover:text-white"
                      >
                        Refresh GPS
                      </button>
                    </div>
                  )}
                </div>
              )}

              {mounted && !locationEnabled && (
                <div className="mt-2 bg-amber-500/15 border border-amber-400/30 rounded-xl px-3 py-2 text-xs text-amber-200">
                  GPS location set nahi hai — Face Scan se sirf aapke selected month ki attendance
                  dikhegi (nayi attendance add nahi hogi).
                </div>
              )}
            </div>

            {/* Face Scan button */}
            <button
              type="button"
              onClick={handleFaceScan}
              disabled={loading}
              className="w-full bg-blue-600 hover:bg-blue-500 active:scale-95 disabled:opacity-50
                         rounded-2xl p-7 flex flex-col items-center gap-3 transition-all shadow-lg cursor-pointer"
            >
              <div className="size-16 rounded-full bg-white/20 flex items-center justify-center">
                {loading ? (
                  <Loader2 className="size-9 text-white animate-spin" />
                ) : (
                  <ScanFace className="size-9 text-white" />
                )}
              </div>
              <div>
                <div className="text-white font-bold text-xl">
                  {loading ? "Camera Start Ho Raha Hai…" : "Face Scan"}
                </div>
                <div className="text-white/70 text-sm mt-0.5">
                  {mounted && !locationEnabled
                    ? "📅 Selected Month Attendance Dekhein"
                    : "🌅 Daily Attendance"}
                </div>
              </div>
            </button>

            {/* Worker Self-Lookup Button — always works regardless of GPS */}
            <button
              type="button"
              onClick={() => {
                hydrate(true).catch(() => {});
                fetchAttendanceForMonth(getTargetMonthPrefix()).catch(() => {});
                setShowWorkerLookup(true);
              }}
              className="w-full bg-white/10 hover:bg-white/15 active:scale-95 border border-white/15
                         rounded-xl p-3.5 flex items-center justify-center gap-2 text-white/90 text-sm font-medium transition-all cursor-pointer"
            >
              <Calendar className="size-4 text-emerald-400" />
              <span>Apni Attendance / Record Check Karein</span>
            </button>
          </div>
        )}

        {/* ── LOCATING ───────────────────────────────────────────────────────── */}
        {step === "locating" && (
          <div className="text-center space-y-4">
            <div className="size-16 rounded-full bg-yellow-500/20 flex items-center justify-center mx-auto">
              <MapPin className="size-8 text-yellow-400 animate-pulse" />
            </div>
            <p className="text-white font-semibold">Location check ho raha hai…</p>
            <p className="text-white/50 text-sm">GPS signal le raha hai</p>
          </div>
        )}

        {/* ── FACE CAMERA (identify) ────────────────────────────────────────── */}
        {step === "face-camera" && (
          <div className="w-full max-w-sm mx-auto space-y-4">
            <div className="text-center">
              <h3 className="text-white font-bold text-lg">Chehra Camera Mein Rakhein</h3>
              <p className="text-white/50 text-sm mt-1">Oval ke andar apna chehra laayein</p>
            </div>
            <div
              className="relative mx-auto w-full rounded-2xl overflow-hidden bg-black border-2 border-white/20"
              style={{ aspectRatio: "3/4", maxHeight: "min(48dvh, 380px)" }}
            >
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover object-center"
                style={{ transform: facing === "user" ? "scaleX(-1)" : undefined }}
              />
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <div
                  className="border-2 border-white/50 border-dashed rounded-full"
                  style={{ width: "55%", height: "65%" }}
                />
              </div>
              <Button
                size="sm"
                variant="secondary"
                className="absolute top-2 right-2 h-8 px-2"
                disabled={loading}
                onClick={flipCamera}
              >
                <SwitchCamera className="size-4 mr-1" />
                {facing === "user" ? "Front" : "Back"}
              </Button>
              {/* Countdown overlay */}
              {!loading && countdown !== null && countdown > 0 && (
                <div className="absolute bottom-4 inset-x-0 flex justify-center pointer-events-none">
                  <div className="bg-black/60 rounded-full size-14 flex items-center justify-center border-2 border-white/40">
                    <span className="text-white font-bold text-2xl">{countdown}</span>
                  </div>
                </div>
              )}
              {loading && (
                <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                  <div className="text-center space-y-2">
                    <Loader2 className="size-8 text-white animate-spin mx-auto" />
                    <p className="text-white text-sm">Scan ho raha hai…</p>
                    {scanProgress && (
                      <p className="text-white/60 text-xs">
                        Sample {scanProgress.done}/{scanProgress.total}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
            <Button
              onClick={captureFaceAndIdentify}
              disabled={loading}
              size="lg"
              className="w-full bg-blue-600 hover:bg-blue-500 text-base"
            >
              <Camera className="size-5 mr-2" />
              {loading ? "Scan ho raha hai…" : "Abhi Scan Karein"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-white/40 hover:text-white w-full"
              onClick={reset}
            >
              Cancel
            </Button>
          </div>
        )}

        {/* ── FACE ENROLL CAMERA ────────────────────────────────────────────── */}
        {step === "face-enrollcamera" && enrollCandidate && (
          <div className="w-full max-w-sm mx-auto space-y-4">
            <div className="text-center">
              <p className="text-white/50 text-sm">Face Register Kar Rahe Hain</p>
              <h3 className="text-white font-bold text-lg mt-0.5">{enrollCandidate.full_name}</h3>
              <p className="text-white/40 text-xs mt-1">Seedha camera ki taraf dekhein</p>
            </div>
            <div
              className="relative mx-auto w-full rounded-2xl overflow-hidden bg-black border-2 border-green-500/40"
              style={{ aspectRatio: "3/4", maxHeight: "min(48dvh, 380px)" }}
            >
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover object-center"
                style={{ transform: facing === "user" ? "scaleX(-1)" : undefined }}
              />
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <div
                  className="border-2 border-green-400/60 border-dashed rounded-full"
                  style={{ width: "55%", height: "65%" }}
                />
              </div>
              <Button
                size="sm"
                variant="secondary"
                className="absolute top-2 right-2 h-8 px-2"
                disabled={loading}
                onClick={flipCamera}
              >
                <SwitchCamera className="size-4 mr-1" />
                {facing === "user" ? "Front" : "Back"}
              </Button>
              {/* Countdown overlay */}
              {!loading && countdown !== null && countdown > 0 && (
                <div className="absolute bottom-4 inset-x-0 flex justify-center pointer-events-none">
                  <div className="bg-black/60 rounded-full size-14 flex items-center justify-center border-2 border-green-400/60">
                    <span className="text-white font-bold text-2xl">{countdown}</span>
                  </div>
                </div>
              )}
              {loading && (
                <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                  <div className="text-center space-y-2">
                    <Loader2 className="size-8 text-white animate-spin mx-auto" />
                    <p className="text-white text-sm">Register ho raha hai…</p>
                    {scanProgress && (
                      <p className="text-white/60 text-xs">
                        Sample {scanProgress.done}/{scanProgress.total}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
            <Button
              onClick={captureEnrollFace}
              disabled={loading}
              size="lg"
              className="w-full bg-green-600 hover:bg-green-500 text-base"
            >
              <Camera className="size-5 mr-2" />
              {loading ? "Processing…" : "Abhi Register Karein"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-white/40 hover:text-white w-full"
              onClick={() => {
                stopCamera();
                setShowNoMatchPopup(true);
                setNoMatchMode("enroll-select");
              }}
            >
              ← Wapas
            </Button>
          </div>
        )}

        {/* ── CONFIRM — naam ke saath confirmation ────────────────────────── */}
        {step === "confirm" && identified && (
          <div className="w-full max-w-sm">
            <Card className="p-7 bg-white/10 border-white/20 text-center space-y-5">
              <div className="size-16 rounded-full bg-blue-500/20 flex items-center justify-center mx-auto">
                <ScanFace className="size-8 text-blue-300" />
              </div>
              <div>
                <p className="text-white/50 text-sm">Face match hua</p>
                <h3 className="text-2xl font-bold text-white mt-1">{identified.full_name}</h3>
                <p className="text-white/40 text-sm mt-1">
                  {identified.role} • 🌅 Daily Attendance
                </p>
                {matchInfo && (
                  <p className="text-white/30 text-xs mt-2">
                    Match score {(100 - matchInfo.distance * 100).toFixed(0)}%
                  </p>
                )}
              </div>
              <p className="text-white/60 text-sm">
                Kya yahi aapka naam hai? Galat naam ho to "Nahi" dabayein.
              </p>
              <div className="space-y-2">
                <Button
                  size="lg"
                  className="w-full bg-green-600 hover:bg-green-500"
                  disabled={loading}
                  onClick={async () => {
                    setLoading(true);
                    try {
                      await markAttendance(identified);
                    } finally {
                      setLoading(false);
                    }
                  }}
                >
                  <CheckCircle2 className="size-5 mr-2" />
                  Haan, Main Hoon — Attendance Lagayein
                </Button>
                <Button
                  variant="outline"
                  className="w-full border-white/20 text-white/80 hover:bg-white/10 bg-transparent"
                  disabled={loading}
                  onClick={() => {
                    setIdentified(null);
                    setMatchInfo(null);
                    handleFaceScan();
                  }}
                >
                  Nahi — Dobara Scan Karein
                </Button>
              </div>
            </Card>
          </div>
        )}

        {step === "done" && identified && (
          <div className="w-full max-w-sm">
            <Card className="p-8 bg-white/10 border-white/20 text-center space-y-5">
              <div
                className={`size-20 rounded-full flex items-center justify-center mx-auto ${
                  attendanceAdded ? "bg-green-500/20" : "bg-amber-500/20"
                }`}
              >
                {attendanceAdded ? (
                  <CheckCircle2 className="size-10 text-green-400" />
                ) : (
                  <ScanFace className="size-10 text-amber-300" />
                )}
              </div>
              <div>
                <h3 className="text-2xl font-bold text-white">
                  {attendanceAdded ? "Attendance Mark! ✅" : "Face Verified (View Only)"}
                </h3>
                <p className="text-white mt-2 text-3xl font-extrabold tracking-tight">
                  {identified.full_name}
                </p>
                {attendanceAdded ? (
                  <p className="text-white/40 text-sm mt-1">
                    🌅 Daily Attendance &nbsp;•&nbsp;
                    {new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
                  </p>
                ) : (
                  <p className="text-amber-200/90 text-xs mt-2 bg-amber-500/15 border border-amber-400/30 rounded-lg px-3 py-2">
                    GPS location add nahi hai — nayi attendance add nahi hui. Neeche aapke selected
                    month ki attendance hai.
                  </p>
                )}
              </div>

              {/* Monthly attendance count — click for date-wise detail */}
              {monthCount && (
                <button
                  type="button"
                  onClick={() => setShowMonthDetail(true)}
                  className="w-full bg-white/10 hover:bg-white/20 active:scale-95 transition-all rounded-2xl p-4 space-y-1 border border-white/10 shadow-lg cursor-pointer"
                >
                  <p className="text-white/50 text-xs uppercase tracking-wider">
                    Is Mahine Ki Attendance
                  </p>
                  <div className="flex items-end justify-center gap-1">
                    <span className="text-4xl font-bold text-green-400">{monthCount.present}</span>
                    <span className="text-white/40 text-lg mb-0.5">/ {monthCount.total} din</span>
                  </div>
                  <p className="text-white/50 text-xs font-medium">
                    {new Date(`${getTargetMonthPrefix()}-01T00:00:00`).toLocaleDateString("en-IN", {
                      month: "long",
                      year: "numeric",
                    })}{" "}
                    — 👆 detail dekhne ke liye dabayein
                  </p>
                </button>
              )}

              <Button onClick={reset} className="w-full" size="lg" variant="secondary">
                Dusra Employee
              </Button>
            </Card>
          </div>
        )}
      </div>

      {/* ── GPS BLOCK MODAL (only when office_location IS configured & fails) ─ */}
      {gpsBlockModal && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center p-4 z-50">
          <div className="bg-slate-800 rounded-2xl w-full max-w-sm p-6 space-y-4 text-center border border-red-500/30 shadow-2xl">
            <div className="size-14 rounded-full bg-red-500/20 flex items-center justify-center mx-auto">
              <MapPin className="size-7 text-red-400" />
            </div>
            <div>
              <h3 className="text-white font-bold text-lg">
                {gpsBlockModal === "outside" ? "Location Galat Hai" : "GPS Access Chahiye"}
              </h3>
              <p className="text-white/60 text-sm mt-1">
                {gpsBlockModal === "outside"
                  ? `Aap ${outsideLabel} ke bahar hain. Nayi attendance mark karne ke liye office par aayein.`
                  : "GPS access nahi mila. Nayi attendance mark karne ke liye browser settings mein location allow karein."}
              </p>
            </div>
            <div className="space-y-2 pt-1">
              <Button
                className="w-full bg-blue-600 hover:bg-blue-500"
                onClick={() => {
                  setGpsBlockModal(null);
                  void handleFaceScan();
                }}
              >
                Dobara Try Karein
              </Button>
              <Button
                variant="secondary"
                className="w-full"
                onClick={() => {
                  setGpsBlockModal(null);
                  hydrate(true).catch(() => {});
                  fetchAttendanceForMonth(getTargetMonthPrefix()).catch(() => {});
                  setShowWorkerLookup(true);
                }}
              >
                Sirf Attendance Record Check Karein
              </Button>
              <Button
                variant="ghost"
                className="w-full text-white/60 hover:text-white"
                onClick={() => setGpsBlockModal(null)}
              >
                Band Karein
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── WORKER LOOKUP POPUP (Check attendance anytime) ───────────────────── */}
      {showWorkerLookup && (
        <div className="fixed inset-0 bg-black/85 flex items-end sm:items-center justify-center p-3 z-50">
          <div className="bg-slate-800 rounded-2xl w-full max-w-md max-h-[88vh] flex flex-col overflow-hidden shadow-2xl border border-white/10">
            <div className="p-4 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="size-5 text-emerald-400" />
                <div>
                  <h3 className="text-white font-bold text-base">Apna Record Dekhein</h3>
                  <p className="text-white/50 text-xs">
                    Apna naam select karke live attendance check karein
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="text-white/60 hover:text-white"
                onClick={() => setShowWorkerLookup(false)}
              >
                ✕
              </Button>
            </div>

            <div className="p-3 border-b border-white/10">
              <div className="relative">
                <Search className="size-4 text-white/40 absolute left-3 top-2.5" />
                <Input
                  placeholder="Naam khojein (e.g. Abbas, Amir)..."
                  value={lookupSearch}
                  onChange={(e) => setLookupSearch(e.target.value)}
                  className="pl-9 bg-white/5 border-white/10 text-white placeholder:text-white/30 h-9"
                />
              </div>
            </div>

            <div className="p-3 overflow-y-auto space-y-2 flex-1 max-h-[50vh]">
              {getEmployees()
                .filter(
                  (e) => e.active && e.full_name.toLowerCase().includes(lookupSearch.toLowerCase()),
                )
                .map((emp) => {
                  const todayRec = getAttendanceForDate(todayString()).find(
                    (r) => r.employee_id === emp.id,
                  );
                  const isPresentToday =
                    todayRec && (todayRec.status === "present" || todayRec.status === "late");
                  const isAbsentToday = todayRec && todayRec.status === "absent";

                  return (
                    <button
                      key={emp.id}
                      onClick={() => {
                        setIdentified(emp);
                        setShowWorkerLookup(false);
                        setShowMonthDetail(true);
                      }}
                      className="w-full text-left p-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-between transition-all"
                    >
                      <div>
                        <div className="text-white font-semibold text-sm">{emp.full_name}</div>
                        <div className="text-white/40 text-xs capitalize">{emp.role}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        {isPresentToday ? (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-green-500/20 text-green-400 border border-green-500/30">
                            Aaj: Present (1)
                          </span>
                        ) : isAbsentToday ? (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-red-500/20 text-red-400 border border-red-500/30">
                            Aaj: Absent (0)
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white/10 text-white/50 border border-white/10">
                            Baki Hai
                          </span>
                        )}
                        <ChevronRight className="size-4 text-white/30" />
                      </div>
                    </button>
                  );
                })}
            </div>

            <div className="p-3 border-t border-white/10">
              <Button
                className="w-full"
                variant="secondary"
                onClick={() => setShowWorkerLookup(false)}
              >
                Band Karein
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── MONTH DETAIL POPUP (date-wise 1/0 + salary) ─────────────────────── */}
      {showMonthDetail &&
        identified &&
        (() => {
          const det = buildMonthDetail(identified);
          const chunks: (typeof det.days)[] = [];
          for (let i = 0; i < det.days.length; i += 10) chunks.push(det.days.slice(i, i + 10));
          return (
            <div className="fixed inset-0 bg-black/80 flex items-end sm:items-center justify-center p-3 z-50">
              <div className="bg-slate-800 rounded-2xl w-full max-w-md max-h-[88vh] flex flex-col overflow-hidden shadow-2xl border border-white/10">
                <div className="p-4 border-b border-white/10">
                  <h3 className="text-white font-bold">{identified.full_name}</h3>
                  <p className="text-white/50 text-xs">
                    {new Date(`${getTargetMonthPrefix()}-01T00:00:00`).toLocaleDateString("en-IN", {
                      month: "long",
                      year: "numeric",
                    })}{" "}
                    — date wise attendance (1 = present, 0 = chhutti)
                  </p>
                </div>

                <div className="p-3 overflow-auto space-y-3">
                  {chunks.map((row, i) => (
                    <div key={i} className="rounded-xl border border-white/10 overflow-hidden">
                      <div className="grid grid-cols-10">
                        {row.map((d) => (
                          <div
                            key={d.date}
                            className="text-center text-[11px] py-1 bg-white/10 text-white/70 border-r border-white/10 last:border-r-0"
                          >
                            {d.day}
                          </div>
                        ))}
                      </div>
                      <div className="grid grid-cols-10">
                        {row.map((d) => (
                          <div
                            key={d.date}
                            className={`text-center text-sm font-bold py-2 border-r border-white/10 last:border-r-0 ${
                              d.value === 1
                                ? "bg-green-500/20 text-green-400"
                                : "bg-red-500/10 text-red-400/70"
                            }`}
                          >
                            {d.value}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="p-4 border-t border-white/10 space-y-2">
                  <div className="flex justify-between text-sm text-white/70">
                    <span>Total Present Din</span>
                    <span className="font-semibold text-green-400">
                      {det.presentDays} / {det.daysInMonth}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm text-white/70">
                    <span>Per Day</span>
                    <span>₹{Math.round(det.perDayBase).toLocaleString("en-IN")}</span>
                  </div>
                  <div className="flex justify-between text-base font-bold text-white">
                    <span>Salary (present din ki)</span>
                    <span className="text-green-400">
                      ₹{Math.round(det.salary).toLocaleString("en-IN")}
                    </span>
                  </div>
                  <Button
                    className="w-full mt-2"
                    variant="secondary"
                    onClick={() => setShowMonthDetail(false)}
                  >
                    Band Karein
                  </Button>
                </div>
              </div>
            </div>
          );
        })()}

      {/* ── ADMIN-ABSENT BLOCK POPUP ───────────────────────────────────────── */}
      {blockedEmp && (
        <div className="fixed inset-0 bg-black/85 flex items-center justify-center p-4 z-50">
          <div className="bg-slate-800 rounded-2xl w-full max-w-sm p-6 space-y-4 text-center border border-red-500/30 shadow-2xl">
            <div className="size-14 rounded-full bg-red-500/20 flex items-center justify-center mx-auto">
              <ScanFace className="size-7 text-red-400" />
            </div>
            <h3 className="text-3xl font-extrabold text-red-400">CONTACT TO BOSS</h3>
            <p className="text-white/70 text-sm">
              {blockedEmp.full_name} ki aaj ki chutti admin ne mark ki hai. Attendance ab sirf admin
              hi badal sakta hai.
            </p>
            <Button className="w-full" variant="secondary" onClick={() => setBlockedEmp(null)}>
              Theek Hai
            </Button>
          </div>
        </div>
      )}

      {/* ── NO-MATCH POPUP ─────────────────────────────────────────────────── */}
      {showNoMatchPopup && (
        <div className="fixed inset-0 bg-black/80 flex items-end sm:items-center justify-center p-4 z-50">
          <div className="bg-slate-800 rounded-2xl w-full max-w-sm max-h-[85vh] flex flex-col overflow-hidden shadow-2xl border border-white/10">
            {/* Choose action — only "scan again" */}
            {noMatchMode === "choose" && (
              <div className="p-6 space-y-4">
                <div className="text-center space-y-1">
                  <div className="size-12 rounded-full bg-orange-500/20 flex items-center justify-center mx-auto mb-3">
                    <ScanFace className="size-6 text-orange-400" />
                  </div>
                  <h3 className="text-white font-bold text-lg">Face Match Nahi Hua</h3>
                  <p className="text-white/50 text-sm">{noMatchReason || "Dobara scan karein."}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowNoMatchPopup(false);
                    setNoMatchMode(null);
                    handleFaceScan();
                  }}
                  className="w-full bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 rounded-xl p-4 flex items-center gap-3 transition-all text-left"
                >
                  <div className="size-10 rounded-full bg-blue-500/20 flex items-center justify-center shrink-0">
                    <ScanFace className="size-5 text-blue-400" />
                  </div>
                  <div>
                    <div className="text-white font-semibold text-sm">Dobara Scan Karein</div>
                    <div className="text-white/40 text-xs mt-0.5">
                      Achchi roshni mein seedha camera dekhein
                    </div>
                  </div>
                  <ChevronRight className="size-4 text-white/30 ml-auto" />
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full text-white/60 hover:text-white"
                  onClick={() => {
                    setShowNoMatchPopup(false);
                    setNoMatchMode(null);
                  }}
                >
                  Band Karein
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
