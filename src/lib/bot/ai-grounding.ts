/** Reject empty/overlong outputs, missing URLs/numbers, and newly introduced numbers. */
export function isGroundedRewrite(source: string, candidate: string): boolean {
  if (!candidate.trim() || candidate.length > 1200) return false;
  const anchors = (s: string): string[] => {
    const matches = s.match(/https?:\/\/[^\s)]+|[\d০-৯](?:[\d০-৯,./:-]*[\d০-৯])?/g);
    return matches ? [...matches] : [];
  };
  const sourceAnchors = anchors(source);
  const candidateAnchors = anchors(candidate);
  return sourceAnchors.every((a) => candidateAnchors.includes(a)) && candidateAnchors.every((a) => sourceAnchors.includes(a));
}
