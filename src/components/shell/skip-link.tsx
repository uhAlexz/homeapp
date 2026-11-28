/**
 * Visually hidden "Skip to content" link; the first focusable element on every signed-in page.
 * Becomes a small white pill top-left when focused and jumps to `#main-content`.
 */
export function SkipLink({ targetId = "main-content" }: { targetId?: string }) {
  return (
    <a
      href={`#${targetId}`}
      data-testid="skip-link"
      className="sr-only focus:not-sr-only focus:fixed focus:top-[max(0.75rem,env(safe-area-inset-top))] focus:left-[max(0.75rem,env(safe-area-inset-left))] focus:z-[100] focus:inline-flex focus:h-9 focus:items-center focus:rounded-full focus:bg-white focus:px-4 focus:text-sm focus:font-medium focus:text-black focus:shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
    >
      Skip to content
    </a>
  );
}
