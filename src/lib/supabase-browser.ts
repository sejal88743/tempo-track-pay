import { supabase } from "@/integrations/supabase/client";

// The real Supabase client connected to the user's Supabase project
export const sb = supabase;

// Stable per-device identifier (never leaves this browser).
const DEVICE_KEY = "tsa_device_id";
let memoryDeviceId: string | null = null;

export function generateSafeUuid(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6]! & 0x0f) | 0x40;
      bytes[8] = (bytes[8]! & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  } catch {
    /* fallback below */
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getDeviceId(): string {
  if (typeof window === "undefined") return "server";
  if (memoryDeviceId) return memoryDeviceId;
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = generateSafeUuid();
      localStorage.setItem(DEVICE_KEY, id);
    }
    memoryDeviceId = id;
    return id;
  } catch {
    memoryDeviceId = generateSafeUuid();
    return memoryDeviceId;
  }
}
