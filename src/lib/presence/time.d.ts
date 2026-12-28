/** "4:32 PM" today, "Yesterday 4:32 PM", then the weekday, then the date. */
export function formatClock(at: number, now?: number, locale?: string): string;
/** "just now", "7 min", "2 h 5 min", "3 days". */
export function formatDuration(ms: number): string;
