export function initialAssetUrl(saved, defaultUrl) {
  const url = saved?.trim().replace(/\/+$/, "");
  return !url || /^http:\/\/(localhost|127\.0\.0\.1):4000$/i.test(url) ? defaultUrl : url;
}
