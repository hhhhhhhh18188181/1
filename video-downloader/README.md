# Pobieracz wideo

Rozszerzenie do Chrome (i Edge, Brave, Opery), które wykrywa wideo na stronach i zapisuje je na dysku bez limitu pobrań. Nie wysyła nigdzie żadnych danych.

## Instalacja

1. Zapisz folder `video-downloader` w stałym miejscu na dysku. Chrome czyta rozszerzenie z tego folderu, więc nie usuwaj go po instalacji.
2. Wejdź na `chrome://extensions` i włącz **Tryb dewelopera** (prawy górny róg).
3. Kliknij **Załaduj rozpakowane** i wskaż folder `video-downloader`.
4. Przypnij ikonę: kliknij symbol puzzla obok paska adresu, a potem pinezkę.

## Używanie

1. Otwórz stronę z wideo i włącz odtwarzanie. Na ikonie pojawi się liczba wykrytych materiałów.
2. Kliknij ikonę, wybierz jakość i **Pobierz**. Plik zapisze się pod tytułem filmu widocznym na liście. Tytuł możesz przed pobraniem zmienić.
3. Strumienie HLS i DASH pobierają się w osobnej karcie. Nie zamykaj jej do końca.

Strony otwarte przed instalacją trzeba odświeżyć.

Przy strumieniach HLS i DASH potrzeba chwilowo około trzy razy tyle wolnego miejsca, ile zajmuje film. Pliki robocze znikają po zapisaniu.


## Co działa

- zwykłe pliki (MP4, WebM, MOV, MP3 i podobne); pliki audio są wykrywane dopiero po zaznaczeniu w okienku „Wykrywaj też audio”
- strumienie HLS i DASH, z wyborem jakości i ścieżki dźwiękowej, składane do MP4 bez utraty jakości
- nagrywanie transmisji na żywo HLS
- Vimeo, o ile film nie ma DRM
- X (Twitter), Facebook (także rolki) i TikTok, sprawdzone na publicznych filmach

## Co nie działa

- materiały z DRM (Netflix, HBO Max, Disney+, Prime Video, część filmów na Vimeo)
- YouTube
- transmisje na żywo DASH
- napisy

Pobieraj tylko to, do czego masz prawo.

## Licencje

`lib/vendor/mediabunny.min.mjs` to biblioteka [Mediabunny](https://mediabunny.dev) 1.66.8 na licencji MPL-2.0.
