import { useEffect, useState } from "react";
import { ErrorCard, Loading } from "./components/Loading.tsx";
import { Pages } from "./components/Pages.tsx";
import { ApiError, api } from "./lib/api.ts";
import type { State } from "./lib/wire.ts";
import { ReviewProvider } from "./store.tsx";

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [failure, setFailure] = useState<{ message: string; gone: boolean } | null>(null);
  useEffect(() => {
    api
      .state()
      .then(setState)
      .catch((error: unknown) =>
        setFailure({
          message: error instanceof Error ? error.message : String(error),
          gone: error instanceof ApiError && error.status === 404,
        }),
      );
  }, []);
  if (failure !== null) {
    return (
      <ErrorCard
        title="This review isn't available"
        // Only a session that is not there leaves us guessing why; any other failure says itself.
        detail={
          failure.gone
            ? `It finished, or follow-me stopped serving it (${failure.message}).`
            : failure.message
        }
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
