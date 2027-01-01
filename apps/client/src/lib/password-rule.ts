import { useEffect, useState } from 'react';

import { api } from './api';

const USUAL = 8;
let known = USUAL;

/** The shortest password this server takes (the admin sets it in App settings), asked each time it matters. */
export async function minPasswordLength(): Promise<number> {
  try {
    known = (await api.health()).minPasswordLength ?? USUAL;
  } catch {
    // Not reachable: whatever is sent next says so.
  }
  return known;
}

/** The same for a form's hint, updated when the answer comes. */
export function useMinPasswordLength(): number {
  const [length, setLength] = useState(known);
  useEffect(() => {
    let mounted = true;
    void minPasswordLength().then((n) => mounted && setLength(n));
    return () => {
      mounted = false;
    };
  }, []);
  return length;
}
