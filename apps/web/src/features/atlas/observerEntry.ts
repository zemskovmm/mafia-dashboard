// No session, server, paired link or live game participates in detector trials.
export function observerRehearsal(url: URL, development: boolean) {
  return (
    development &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
    url.pathname === "/observer.html" &&
    !url.search &&
    !url.hash
  );
}
