import { useEffect, useRef } from 'react';

/** What there is to go back from, with whatever is on top last. */
const steps: { go: () => void }[] = [];

/** While this is on screen, going back does `go`. The Android button and gesture, and back in a browser, all end up here. */
export function useBack(go: () => void, on = true) {
  const step = useRef({ go });
  useEffect(() => {
    step.current.go = go;
  });
  useEffect(() => {
    if (!on) return;
    const mine = step.current;
    steps.push(mine);
    return () => void steps.splice(steps.indexOf(mine), 1);
  }, [on]);
}

/** One step up. False when there is nothing left to go back from. */
export function goBack(): boolean {
  const top = steps.at(-1);
  top?.go();
  return !!top;
}
