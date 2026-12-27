// Łączy okna dodatku ze skryptem page.js, który działa wewnątrz strony YouTube.
let lastId = 0;
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const id = ++lastId;
  const onReply = (event) => {
    const data = JSON.parse(event.detail);
    if (data.id !== id) return;
    document.removeEventListener("yt-txt-reply", onReply);
    reply(data.result);
  };
  document.addEventListener("yt-txt-reply", onReply);
  document.dispatchEvent(new CustomEvent("yt-txt-request", { detail: JSON.stringify({ id, ...message }) }));
  return true;
});
