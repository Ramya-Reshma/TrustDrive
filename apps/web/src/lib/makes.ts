/** Makes offered in the Buy filters and the home page search. */
export const MAKES = ['Hyundai', 'Maruti Suzuki', 'Tata', 'Mahindra', 'Honda', 'Toyota', 'Kia'];

/** What the customer typed, as the make the API knows ("maruti" finds "Maruti Suzuki"). Unknown makes pass through. */
export function matchMake(typed: string): string {
  const text = typed.trim();
  const lower = text.toLowerCase();
  if (!lower) return '';
  return MAKES.find((m) => m.toLowerCase().startsWith(lower) || lower.startsWith(m.toLowerCase())) ?? text;
}
