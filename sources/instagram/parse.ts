export function isInstagramProfileUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  if (!URL.canParse(url, "https://www.instagram.com")) return false;
  const parsed = new URL(url, "https://www.instagram.com");
  if (
    !/^https?:$/.test(parsed.protocol) ||
    !/(^|\.)instagram\.com$/.test(parsed.hostname)
  )
    return false;
  const handle = parsed.pathname.match(/^\/([^/?#]+)\/?$/)?.[1];
  if (!handle) return false;
  return ![
    "",
    "accounts",
    "about",
    "api",
    "developer",
    "direct",
    "explore",
    "legal",
    "reels",
    "stories",
    "web",
  ].includes(handle.toLowerCase());
}
