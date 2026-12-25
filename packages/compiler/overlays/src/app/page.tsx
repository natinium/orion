/**
 * Clean canvas: Orion's decision loop replaces this page with real,
 * composed UI. Until then it proves the shell renders end-to-end.
 */
export default function HomePage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-2 bg-background">
      <p className="text-muted-foreground text-sm tracking-wide">Orion Base Ready</p>
    </main>
  );
}
