/** Tomorrow at 19:30: where a new event starts until the host picks a time. */
export function defaultEventStart() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(19, 30, 0, 0);
  return d;
}
