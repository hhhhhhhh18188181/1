# Pobierz transkrypcję (dodatek do Chrome)

Zapisuje transkrypcje filmów z YouTube i Vimeo do plików `.txt`. Plik nazywa się tak jak film (bez znaków niedozwolonych w nazwach plików).

## Instalacja

1. Rozpakuj folder `transkrypcje-youtube` w stałe miejsce na dysku. Chrome korzysta z niego cały czas, więc go nie usuwaj.
2. Wejdź na `chrome://extensions`.
3. Włącz **Tryb dewelopera** (prawy górny róg).
4. Kliknij **Załaduj rozpakowane** i wskaż ten folder.
5. Odśwież otwarte karty YouTube i Vimeo (F5).

Aktualizacja: podmień pliki w tym samym folderze, kliknij strzałkę odświeżania przy dodatku na `chrome://extensions` i odśwież karty.

## Jeden film

- YouTube: przycisk **Pobierz transkrypcję** pod filmem. Vimeo: ten sam przycisk w prawym dolnym rogu strony.
- Shift + kliknięcie: tekst ze znacznikami czasu.
- Shorts: kliknij ikonę dodatku na pasku Chrome i **Pobierz transkrypcję tego filmu**.
- Język: wybierasz go po kliknięciu ikony dodatku. Wybór dotyczy też przycisku na stronie i całych playlist.
  „Automatycznie" oznacza na YouTube język podany przez YouTube, a na Vimeo język przeglądarki, potem angielski.
  Gdy film nie ma wybranego języka, dodatek pobiera dostępny i pisze o tym na przycisku.

## Playlista lub cały kanał YouTube

1. Kliknij ikonę dodatku i wklej link do playlisty lub kanału.
2. Na liście odznacz filmy, których nie chcesz, i kliknij **Pobierz**.
3. Pliki trafią do `Pobrane/Transkrypcje/<nazwa playlisty lub kanału>`.

Nie zamykaj karty z listą ani karty YouTube, którą dodatek otworzy w tle. Gdy YouTube przestanie odpowiadać, dodatek przerwie, a **Pobierz** dokończy resztę.

## Pamięć

Na stronie jest na stałe tylko mały przycisk. Kod pobierający wczytuje się dopiero po kliknięciu i nic nie działa w tle.

## Ograniczenia

Film musi mieć napisy (także automatyczne). Dodatek niczego nie wysyła poza YouTube i Vimeo.
