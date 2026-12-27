// Wczytuje właściwy kod na stronę dopiero wtedy, gdy ktoś poprosi o transkrypcję.
// Używane przez background.js, popup.js i bulk.js.
async function runInTab(tabId, command, options = {}) {
  const { url = "" } = await chrome.tabs.get(tabId);
  const youtube = url.startsWith("https://www.youtube.com/");
  if (!youtube && !url.startsWith("https://vimeo.com/")) return { error: "Otwórz film na YouTube lub Vimeo" };
  const target = { tabId };
  const world = youtube ? "MAIN" : "ISOLATED"; // YouTube wymaga danych samej strony
  const { language = "" } = await chrome.storage.local.get("language");

  const [loaded] = await chrome.scripting.executeScript({ target, world, func: () => Boolean(window.transcriptCommands) });
  if (!loaded.result)
    await chrome.scripting.executeScript({ target, world, files: ["text.js", youtube ? "youtube.js" : "vimeo.js"] });
  const [answer] = await chrome.scripting.executeScript({
    target,
    world,
    args: [command, { language, ...options }],
    func: async (name, options) => {
      try {
        return await window.transcriptCommands[name](options);
      } catch (error) {
        return { error: error.message };
      }
    },
  });
  return answer.result ?? { error: "Strona nie odpowiada, odśwież ją (F5)" };
}
