export function registerPwa(): void {
  if (!("serviceWorker" in navigator) || !import.meta.env.PROD) return;

  const buildId =
    typeof __APP_BUILD_ID__ !== "undefined" && __APP_BUILD_ID__
      ? String(__APP_BUILD_ID__)
      : "dev";
  const swUrl = `/sw.js?v=${encodeURIComponent(buildId)}`;
  const scope = "/";

  const register = () => {
    navigator.serviceWorker.register(swUrl, { scope }).catch((error) => {
      console.warn("[pwa] Service worker registration failed", error);
    });
  };

  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
