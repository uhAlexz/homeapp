export function greeting(hour: number): string {
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export function DashboardContent({
  username,
  title,
  slogan,
}: {
  username: string;
  title: string;
  slogan: string;
}) {
  return (
    <div className="space-y-8">
      <header className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {greeting(new Date().getHours())}, {username}
        </p>
        <h1 className="font-display text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
          {title}
        </h1>
        <p className="max-w-xl text-base text-muted-foreground">{slogan}</p>
      </header>

      <section className="rounded-xl border border-border bg-card/50 p-6">
        <p className="text-sm text-muted-foreground">
          Your projects, containers and cleanup tools will live here.
        </p>
      </section>
    </div>
  );
}
