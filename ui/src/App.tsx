import { useEffect, useState } from "react";
import { Handoff } from "./components/Handoff.tsx";
import { ErrorCard, Loading } from "./components/Loading.tsx";
import { ReviewPage } from "./components/ReviewPage.tsx";
import { api } from "./lib/api.ts";
import { useRoute } from "./lib/route.ts";
import type { State } from "./lib/wire.ts";
import { ReviewProvider } from "./store.tsx";

export function App() {
  const route = useRoute();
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
      {route === "report" ? <Handoff /> : <ReviewPage />}
    </ReviewProvider>
  );
}
