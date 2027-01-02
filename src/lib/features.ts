// Personal layer (lists, Today, reminders, shared lists, personal templates).
// Hidden by default (D11, L19): Loop leads with store handoffs. Build with
// VITE_PERSONAL_LAYER=true to show it. Hiding it never changes stored data.
export function isPersonalLayerEnabled(env: Record<string, unknown> | undefined): boolean {
  return env?.VITE_PERSONAL_LAYER === 'true';
}
