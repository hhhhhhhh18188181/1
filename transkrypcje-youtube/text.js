// Wspólne dla YouTube, Vimeo i pobierania zbiorczego: układ pliku .txt i jego nazwa.
// Transkrypcja to lista: { heading } albo { time, text }.
var transcriptText = (() => {
  // Bez znaczników czasu: zwykłe akapity, dzielone na końcu zdania lub po ok. 900 znakach.
  function toParagraphs(parts) {
    const blocks = [];
    let paragraph = "";
    const flush = () => {
      if (paragraph) blocks.push(paragraph);
      paragraph = "";
    };
    for (const part of parts) {
      if (part.heading) {
        flush();
        blocks.push(`## ${part.heading}`);
      } else if (part.text) {
        paragraph += (paragraph && " ") + part.text;
        if (paragraph.length > 900 || (paragraph.length > 500 && /[.!?…]["”)]?$/.test(paragraph))) flush();
      }
    }
    flush();
    return blocks.join("\n\n");
  }

  const toTimedLines = (parts) =>
    parts
      .filter((part) => part.heading || part.text)
      .map((part) => (part.heading ? `\n## ${part.heading}` : `[${part.time}] ${part.text}`))
      .join("\n")
      .trim();

  return {
    file(headerLines, parts, withTimes) {
      const body = withTimes ? toTimedLines(parts) : toParagraphs(parts);
      return `${headerLines.filter(Boolean).join("\n")}\n\n${body}\n`;
    },
    // Nazwa dozwolona w Windows i macOS.
    name(title, limit = 120) {
      const name = [...title.replace(/[\\/:*?"<>|~\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim()]
        .slice(0, limit)
        .join("")
        .replace(/^[. ]+|[. ]+$/g, "");
      if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) return `_${name}`; // nazwy zastrzeżone w Windows
      return name || "transkrypcja";
    },
    save(title, text) {
      const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${this.name(title)}.txt`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    },
  };
})();
