/** Four colored pills + wordmark. */
export function Logo() {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden className="grid grid-cols-2 gap-0.5">
        <span className="h-2.5 w-1.5 rounded-full bg-coral" />
        <span className="h-2.5 w-1.5 rounded-full bg-mustard" />
        <span className="h-2.5 w-1.5 rounded-full bg-cobalt" />
        <span className="h-2.5 w-1.5 rounded-full bg-teal" />
      </span>
      <span className="text-lg font-medium tracking-tight">Hookly</span>
    </span>
  );
}
