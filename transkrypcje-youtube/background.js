// Strona vimeo.com nie może sama pobrać tych plików (CORS), dodatek może.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.command !== "vimeo-fetch") return;
  const { protocol, hostname } = new URL(message.url);
  if (protocol !== "https:" || !["player.vimeo.com", "captions.vimeo.com"].includes(hostname)) {
    reply({ error: "Niedozwolony adres" });
    return;
  }
  fetch(message.url)
    .then(async (response) => reply(response.ok ? { text: await response.text() } : { error: `HTTP ${response.status}` }))
    .catch((error) => reply({ error: String(error) }));
  return true;
});
