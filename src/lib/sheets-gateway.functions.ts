import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const TABS = ["Employees", "Attendance", "Salary", "Leaves", "Advances", "Tempos"] as const;

function getApiKeysOptional() {
  const lovable = typeof process !== "undefined" ? process.env?.LOVABLE_API_KEY : undefined;
  const key = typeof process !== "undefined" ? process.env?.GOOGLE_SHEETS_API_KEY : undefined;
  if (!lovable || !key) {
    return null;
  }
  return { lovable, key };
}

const GATEWAY = "https://connector-gateway.lovable.dev/google_sheets/v4";

function authHeaders() {
  const keys = getApiKeysOptional();
  if (!keys) throw new Error("Google Sheets integration is not configured.");
  return {
    Authorization: `Bearer ${keys.lovable}`,
    "X-Connection-Api-Key": keys.key,
    "Content-Type": "application/json",
  };
}

async function gw(path: string, init?: { method?: string; body?: unknown }) {
  const res = await fetch(`${GATEWAY}${path}`, {
    method: init?.method ?? "GET",
    headers: authHeaders(),
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Sheets API ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json();
}

export const createMasterSpreadsheet = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ title: z.string().max(150).optional() }).parse(d ?? {}))
  .handler(async ({ data }) => {
    try {
      const keys = getApiKeysOptional();
      if (!keys) {
        return { ok: false as const, error: "Google Sheets integration is not configured." };
      }
      const result = await gw("/spreadsheets", {
        method: "POST",
        body: {
          properties: { title: data.title ?? "Transport Staff" },
          sheets: TABS.map((t) => ({ properties: { title: t } })),
        },
      });
      const spreadsheetId = result.spreadsheetId as string;
      await gw(`/spreadsheets/${spreadsheetId}/values:batchUpdate`, {
        method: "POST",
        body: {
          valueInputOption: "USER_ENTERED",
          data: [
            {
              range: "Employees!A1:I1",
              values: [
                [
                  "ID",
                  "Name",
                  "Role",
                  "Monthly Salary",
                  "Joining",
                  "Mobile",
                  "Active",
                  "Fingerprint",
                  "Face",
                ],
              ],
            },
            {
              range: "Attendance!A1:I1",
              values: [
                ["ID", "Employee ID", "Name", "Date", "Shift", "Status", "In", "Out", "Method"],
              ],
            },
            {
              range: "Salary!A1:P1",
              values: [
                [
                  "ID",
                  "Employee ID",
                  "Name",
                  "Month",
                  "Days",
                  "Present",
                  "Absent",
                  "Paid Leave",
                  "Unpaid",
                  "Per Day",
                  "Gross",
                  "Advance",
                  "Leave Deduct",
                  "Bonus",
                  "Penalty",
                  "Final",
                ],
              ],
            },
            {
              range: "Leaves!A1:H1",
              values: [["ID", "Employee ID", "Name", "Type", "From", "To", "Reason", "Status"]],
            },
            {
              range: "Advances!A1:H1",
              values: [
                ["ID", "Employee ID", "Name", "Amount", "Reason", "Date", "Status", "Deducted"],
              ],
            },
            {
              range: "Tempos!A1:C1",
              values: [["ID", "Vehicle Number", "Active"]],
            },
          ],
        },
      });
      return {
        ok: true as const,
        spreadsheetId,
        url: `https://docs.google.com/spreadsheets/d/${spreadsheetId}`,
      };
    } catch (err) {
      console.warn("[createMasterSpreadsheet error]", err);
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

export const syncTabToSheet = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z
      .object({
        spreadsheetId: z.string().min(1),
        tab: z.enum(TABS),
        rows: z.array(z.array(z.unknown())),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    try {
      const keys = getApiKeysOptional();
      if (!keys) {
        return {
          ok: false as const,
          count: 0,
          skipped: true as const,
          reason: "Sheets API not configured",
        };
      }
      await gw(`/spreadsheets/${data.spreadsheetId}/values/${data.tab}!A2:Z:clear`, {
        method: "POST",
        body: {},
      });
      if (!data.rows.length) return { ok: true as const, count: 0 };
      const endCol = String.fromCharCode(64 + Math.min(data.rows[0].length, 26));
      await gw(
        `/spreadsheets/${data.spreadsheetId}/values/${data.tab}!A2:${endCol}${data.rows.length + 1}?valueInputOption=USER_ENTERED`,
        { method: "PUT", body: { values: data.rows } },
      );
      return { ok: true as const, count: data.rows.length };
    } catch (err) {
      console.warn("[syncTabToSheet error]", err);
      return {
        ok: false as const,
        count: 0,
        skipped: true as const,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
