/** يضمن اكتمال `switch` على اتحاد مغلق وقت الترجمة. */
export function assertNever(value: never): never {
  throw new Error(`Unhandled variant: ${JSON.stringify(value)}`);
}
