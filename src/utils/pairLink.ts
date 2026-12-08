export const PAIR_CODE_RE = /^[A-Z2-9]{6}$/;

/**
 * Extracts a valid 6-character ProCam pairing code from:
 * - Clean path URL: https://host/p/K53LGH
 * - Legacy query URL: https://host/?pair=K53LGH
 * - Plain 6-letter code: K53LGH
 */
export function extractPairCode(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';

  const upperDirect = trimmed.toUpperCase();
  if (PAIR_CODE_RE.test(upperDirect)) {
    return upperDirect;
  }

  try {
    const url = new URL(trimmed.startsWith('/') ? `https://procam.local${trimmed}` : trimmed);
    const qp = url.searchParams.get('pair')?.trim().toUpperCase() || '';
    if (PAIR_CODE_RE.test(qp)) return qp;

    const pathMatch = url.pathname.match(/(?:^|\/)(?:p|pair)\/([A-Za-z2-9]{6})\/?$/);
    if (pathMatch?.[1]) {
      const code = pathMatch[1].toUpperCase();
      if (PAIR_CODE_RE.test(code)) return code;
    }
  } catch {
    // fallback regex match on arbitrary copied string
  }

  const fallbackMatch = upperDirect.match(/(?:\/P\/|\?PAIR=|&PAIR=|\b)([A-Z2-9]{6})\b/);
  if (fallbackMatch?.[1] && PAIR_CODE_RE.test(fallbackMatch[1])) {
    return fallbackMatch[1];
  }
  return '';
}

export function buildPairUrl(roomCode: string): string {
  const clean = roomCode.trim().toUpperCase();
  if (!PAIR_CODE_RE.test(clean)) return '';
  return `${window.location.origin}/p/${clean}`;
}

export function getInitialPairCodeFromWindow(): string {
  try {
    const full = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const fromQuery = new URLSearchParams(window.location.search).get('pair')?.trim().toUpperCase() || '';
    if (PAIR_CODE_RE.test(fromQuery)) return fromQuery;

    const pathMatch = window.location.pathname.match(/\/p\/([A-Za-z2-9]{6})\/?$/);
    if (pathMatch?.[1]) {
      const code = pathMatch[1].toUpperCase();
      if (PAIR_CODE_RE.test(code)) return code;
    }

    return extractPairCode(full);
  } catch {
    return '';
  }
}
