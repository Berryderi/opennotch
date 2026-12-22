// The PC page's side of an answer that takes longer than jev holds a request (no imports, erasable TypeScript, so
// node --test runs it). jev answers "Still working on that." with an id; the page asks for the rest until it is in.

/** A request that fails is asked again this often; jev gives the command up 30 s after the last one that reached it. */
const RETRIES = 3;
const RETRY_WAIT_MS = 2_000;
const GAVE_UP = "jev stopped before it finished that.";

export interface LatePorts<A> {
  /** Tells the phone what is known so far. */
  interim(answer: A): Promise<void>;
  /** Held by jev until the answer is in, or a while: then it has `pending` again. */
  poll(id: string): Promise<A>;
  wait(ms: number): Promise<unknown>;
  /** Stops the running command. */
  stop(): Promise<void>;
  /** The page still listens, with the pairing code that sent the command. */
  live(): boolean;
}

/** The command's whole answer. null: nobody is waiting for it any more. */
export async function followLate<A extends { pending?: string }>(first: A, ports: LatePorts<A>): Promise<A | null> {
  if (!first.pending) return first;
  const id = first.pending;
  await ports.interim(first);
  let failed = 0;
  while (ports.live()) {
    try {
      const next = await ports.poll(id);
      if (!next.pending) return next;
      failed = 0;
    } catch (error) {
      if ((error as { status?: number }).status === 404 || ++failed > RETRIES) throw new Error(GAVE_UP);
      await ports.wait(RETRY_WAIT_MS);
    }
  }
  // Given up on: stop it, and wait until jev says it is over, so the next command is not refused as "still running".
  try {
    await ports.stop();
    await ports.poll(id);
  } catch {
    // jev ends it by itself 30 s after the last poll.
  }
  return null;
}
