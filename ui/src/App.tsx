import { useEffect, useState } from "react";
import { ErrorCard, Loading } from "./components/Loading.tsx";
import { Pages } from "./components/Pages.tsx";
import { api } from "./lib/api.ts";
import type { State } from "./lib/wire.ts";
import { ReviewProvider } from "./store.tsx";

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    api
      .state()
      .then(setState)
      .catch((error: unknown) =>
        setFailure(error instanceof Error ? error.message : String(error)),
      );
  }, []);
  if (failure !== null) {
    return (
      <ErrorCard
        title="This review isn't available"
        detail={`It finished, or follow-me stopped serving it (${failure}).`}
      />
    );
  }
  if (state === null) return <Loading />;
  return (
    <ReviewProvider initial={state}>
      <Pages />
    </ReviewProvider>
  );
}
