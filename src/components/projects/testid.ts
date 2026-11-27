/** Stable, selector-safe id for data-testid attributes. */
export function testIdFor(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "-");
}
