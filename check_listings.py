"""
Sprawdzanie statusu ogłoszeń (Otomoto / PewneAuto) - aktywne vs wygasłe/usunięte.

Użycie:
    python check_listings.py

Wymaga:
    pip install requests
"""

import requests
import time
import csv
from datetime import datetime

DEAD_PHRASES_OTOMOTO = [
    "Ogłoszenie nieaktualne",
    "To ogłoszenie jest nieaktualne",
    "Niestety, nie znaleźliśmy strony",
    "Strona nie została znaleziona",
    "ad-expired",
    "ogloszenie-zakonczone",
]

# Uwaga: dla pewneauto.pl nie używamy już dopasowywania fraz (patrz check_one) -
# serwer poprawnie zwraca HTTP 404/410 dla nieistniejących ofert, a luźne frazy
# (zwłaszcza "404") dawały fałszywe trafienia na aktywnych ofertach.

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    )
}

LISTINGS = [
    ("ID6IaFkL / Auto3", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IaFkL.html"),
    ("ID6IdU71 / Auto4", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IdU71.html"),
    ("ID6I9qMV", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6I9qMV.html"),
    ("ID6Idv9o", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6Idv9o.html"),
    ("ID6I2MvZ", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6I2MvZ.html"),
    ("ID6IdL4H", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IdL4H.html"),
    ("ID6I89lW / Pawel", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6I89lW.html"),
    ("ID6Ieg79", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6Ieg79.html"),
    ("ID6Ic7Hp", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6Ic7Hp.html"),
    ("ID6I6A8z", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6I6A8z.html"),
    ("ID6IczPg", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IczPg.html"),
    ("ID6IeroN", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IeroN.html"),
    ("ID6IeJp5", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IeJp5.html"),
    ("ID6IcrdM", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IcrdM.html"),
    ("ID6I9V4T", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6I9V4T.html"),
    ("ID6IdqYY", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IdqYY.html"),
    ("ID6Idytr", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6Idytr.html"),
    ("ID6Id2Wc", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6Id2Wc.html"),
    ("ID6IeEXZ", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IeEXZ.html"),
    ("ID6Id4o0", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6Id4o0.html"),
    ("ID6I5Ebv", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6I5Ebv.html"),
    ("ID6IczMS", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IczMS.html"),
    ("ID6IctK9", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IctK9.html"),
    ("ID6HUNP9 / Grzsiek", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6HUNP9.html"),
    ("ID6IdbzV", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IdbzV.html"),
    ("ID6IcrdM", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IcrdM.html"),
    ("ID6IaQZr / Athlon", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IaQZr.html"),
    ("ID6IeRl5", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IeRl5.html"),
    ("ID6IeTEf", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6IeTEf.html"),
    ("ID6If2y4 / Niemcy LPG", "https://www.otomoto.pl/osobowe/oferta/toyota-camry-ID6If2y4.html"),

    ("PewneAuto 420818", "https://pewneauto.pl/oferta/toyota-camry/420818"),
    ("PewneAuto 417656", "https://pewneauto.pl/oferta/toyota-camry/417656"),
    ("PewneAuto 410215", "https://pewneauto.pl/oferta/toyota-camry/410215"),
    ("PewneAuto 421592", "https://pewneauto.pl/oferta/toyota-camry/421592"),
    ("PewneAuto 413994", "https://pewneauto.pl/oferta/toyota-camry/413994"),
    ("PewneAuto 393593", "https://pewneauto.pl/oferta/toyota-camry/393593"),
    ("PewneAuto 410912", "https://pewneauto.pl/oferta/toyota-camry/410912"),
    ("PewneAuto 416295", "https://pewneauto.pl/oferta/toyota-camry/416295"),
    ("PewneAuto 412839", "https://pewneauto.pl/oferta/toyota-camry/412839"),
    ("PewneAuto 407804", "https://pewneauto.pl/oferta/toyota-camry/407804"),
]


def check_one(label: str, url: str) -> dict:
    result = {"label": label, "url": url, "status": "?", "http_code": None, "note": ""}
    try:
        resp = requests.get(url, headers=HEADERS, timeout=15, allow_redirects=True)
        result["http_code"] = resp.status_code

        if resp.status_code in (404, 410):
            result["status"] = "WYGASŁE"
            result["note"] = f"HTTP {resp.status_code}"
            return result

        if resp.status_code != 200:
            result["status"] = "NIEPEWNE"
            result["note"] = f"HTTP {resp.status_code}"
            return result

        text = resp.text

        if "pewneauto.pl" in url:
            # Fraza "404" i inne luźne dopasowania tekstowe dawały fałszywe trafienia
            # (np. "404" pojawiające się przypadkowo w zakodowanym bloku JS na
            # aktywnych ofertach). Serwer poprawnie zwraca HTTP 404/410 dla
            # nieistniejących ofert (obsłużone wyżej), więc tu tylko potwierdzamy
            # aktywną ofertę po obecności znacznika og:type="product" - generyczna
            # strona błędu go nie ma.
            has_product_marker = 'content="product"' in text and 'property="og:type"' in text
            if not has_product_marker:
                result["status"] = "NIEPEWNE"
                result["note"] = "HTTP 200, ale brak znacznika og:type=product"
                return result
            result["status"] = "AKTYWNE"
            return result

        for phrase in DEAD_PHRASES_OTOMOTO:
            if phrase.lower() in text.lower():
                result["status"] = "WYGASŁE"
                result["note"] = f'znaleziono fraze: "{phrase}"'
                return result

        if "otomoto.pl" in url and "ID:" not in text and "meta-og:title" not in text:
            result["status"] = "NIEPEWNE"
            result["note"] = "brak typowych znaczników aktywnej oferty"
            return result

        result["status"] = "AKTYWNE"
        return result

    except requests.exceptions.RequestException as e:
        result["status"] = "NIEPEWNE"
        result["note"] = f"błąd zapytania: {e}"
        return result


def main():
    print(f"Sprawdzam {len(LISTINGS)} ogłoszeń...\n")
    results = []

    for label, url in LISTINGS:
        r = check_one(label, url)
        results.append(r)
        marker = {"AKTYWNE": "✅", "WYGASŁE": "❌", "NIEPEWNE": "⚠️"}[r["status"]]
        print(f"{marker} {r['status']:10s} | {label:25s} | {r['note']}")
        time.sleep(1.5)

    active = [r for r in results if r["status"] == "AKTYWNE"]
    dead = [r for r in results if r["status"] == "WYGASŁE"]
    unsure = [r for r in results if r["status"] == "NIEPEWNE"]

    print(f"\n--- PODSUMOWANIE ---")
    print(f"Aktywne: {len(active)}")
    print(f"Wygasłe/usunięte: {len(dead)}")
    print(f"Niepewne (sprawdź ręcznie): {len(unsure)}")

    if dead:
        print("\nOFERTY DO USUNIĘCIA Z TABELI:")
        for r in dead:
            print(f"  - {r['label']} ({r['url']})")

    if unsure:
        print("\nOFERTY DO RĘCZNEGO SPRAWDZENIA:")
        for r in unsure:
            print(f"  - {r['label']} ({r['url']}) - {r['note']}")

    filename = f"wyniki_{datetime.now().strftime('%Y%m%d_%H%M')}.csv"
    with open(filename, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=["label", "url", "status", "http_code", "note"])
        writer.writeheader()
        writer.writerows(results)
    print(f"\nPełne wyniki zapisane do: {filename}")


if __name__ == "__main__":
    main()
