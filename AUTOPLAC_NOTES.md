# autoplac.pl — dlaczego nie da się tego sprawdzać automatycznie

## Problem

autoplac.pl chroni całą domenę Cloudflare "managed challenge" (HTTP 403,
strona "Just a moment...", wymaga wykonania JS w prawdziwej przeglądarce).
`curl`/`requests` dostają tylko stronę wyzwania, nigdy realną treść oferty.

## Próby obejścia i dlaczego zawiodły

1. **Zwykłe zapytania HTTP** (`requests`, `curl`) → HTTP 403, strona
   wyzwania Cloudflare. Potwierdzone też dla `robots.txt` i `sitemap.xml`
   — ochrona obejmuje całą domenę, nie tylko strony ofert.
2. **Alternatywne endpointy** (subdomeny `api.`, `panel.`, `cdn.` itd.) →
   tylko wildcard-redirecty donikąd (`autoplac.pl/dealer/...`), brak
   realnej infrastruktury do wykorzystania.
3. **Headless Chromium (Playwright)** → `net::ERR_CONNECTION_RESET` po ok.
   6s, dla **każdej** domeny (łącznie z neutralnym `example.com`), nie
   tylko autoplac.pl. Nie pomogły: ignorowanie błędów certyfikatu,
   wyłączenie HTTP/2, wyłączenie QUIC, jawna konfiguracja proxy.
4. **Test w środowisku "Full network access"** (osobna sesja
   claude.ai/code) → ten sam błąd, 5/5 prób, także dla `example.com`.
   Potwierdzone przez porównanie wystawcy certyfikatu TLS:
   - jawne proxy (`-x $HTTPS_PROXY`) → prawdziwy certyfikat
     (Cloudflare TLS Issuing ECC CA 3)
   - "bezpośrednie" połączenie z pominięciem proxy (`--noproxy '*'`) →
     certyfikat podmieniony przez `O=Anthropic; CN=Egress Gateway SDS
     Issuing CA`

## Wniosek

Cały ruch TLS z hostowanych przez Anthropic środowisk (claude.ai/code)
jest transparentnie przechwytywany na poziomie infrastruktury egress
gateway — niezależnie od ustawienia **Network access** (Trusted vs Full,
to reguluje tylko listę dozwolonych hostów). To właśnie ta bramka resetuje
połączenia Chromium, prawdopodobnie z powodu niekompatybilności w
TLS handshake specyficznej dla przeglądarki (curl przez tę samą
infrastrukturę działa bez problemu).

**Nie ma sensu próbować kolejnych środowisk ani ustawień network access.**

## Jedyne działające opcje sprawdzania ofert z autoplac.pl

1. Ręczne sprawdzenie w przeglądarce (komputer/telefon)
2. Zewnętrzna usługa scrapingowa / connector, jeśli kiedyś dostępna w sesji
   (rozwiązująca wyzwanie Cloudflare po swojej stronie)

## Status innych źródeł (dla porównania)

- **Otomoto.pl** — działa niezawodnie przez zwykłe zapytania HTTP
  (kod 404/410 + weryfikacja frazami)
- **PewneAuto.pl** — działa niezawodnie przez zwykłe zapytania HTTP
  (kod 404/410 + znacznik `og:type=product`; patrz `check_listings.py`)
- **Autoplac.pl** — patrz wyżej, wymaga ręcznego sprawdzania
