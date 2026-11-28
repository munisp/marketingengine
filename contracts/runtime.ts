export type JobFrequency = "hourly" | "daily" | "weekly";

export function nextRunForFrequency(frequency: JobFrequency, from = new Date()): Date {
  const next = new Date(from);
  if (frequency === "hourly") {
    next.setUTCMinutes(0, 0, 0);
    next.setUTCHours(next.getUTCHours() + 1);
    return next;
  }
  next.setUTCMinutes(0, 0, 0);
  next.setUTCHours(9);
  if (next <= from) next.setUTCDate(next.getUTCDate() + 1);
  if (frequency === "weekly") {
    while (next.getUTCDay() !== 1 || next <= from) next.setUTCDate(next.getUTCDate() + 1);
  }
  return next;
}

export function cronForFrequency(frequency: JobFrequency): string {
  if (frequency === "hourly") return "0 * * * *";
  if (frequency === "daily") return "0 9 * * *";
  return "0 9 * * 1";
}
