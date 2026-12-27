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

  // Najczęstsze krótkie słowa. Wystarczą, żeby odróżnić języki, które można wybrać w dodatku.
  const COMMON = {
    pl: "się nie jest że to na do jak ale tak co czy ja my po od za jest są ten jego tego być może już",
    en: "the and you that of is it to we this are was have with for not so what be on they i",
    de: "und die der das ich nicht ist wir sie es ein eine zu mit auf sind den vor hier auch dass so",
    es: "que de el la los las una por para es en no con se lo como pero más muy y yo está",
    fr: "les des est vous pas une que je le la et dans pour qui sur nous ce mais avec il c'est",
    uk: "що не це та як на і в у ми ви він вона але так з до я є цей ще було",
  };
  const vocabulary = Object.entries(COMMON).map(([language, words]) => [language, new Set(words.split(" "))]);

  return {
    isLanguage(parts, language) {
      const words = parts.slice(0, 400).flatMap((part) => part.text?.toLowerCase().match(/[\p{L}']+/gu) ?? []);
      const score = (set) => words.filter((word) => set.has(word)).length;
      const [best] = vocabulary.map(([name, set]) => [score(set), name]).sort((a, b) => b[0] - a[0]);
      return best[0] > 0 && best[1] === language;
    },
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
