# CC Lite

Oddzielny, jednorazowy mostek do jednego uzgodnionego czatu testowego. Nie używa kolejki, panelu, bazy ani rozszerzenia głównego CC; nie modyfikuje zarejestrowanych tam tras. Nie otwiera kart, nie wybiera aktywnej karty, nie przełącza fokusu okna i nie czyta historii czatu. Nie korzysta z prywatnych endpointów ani ciasteczek. Brak nasłuchu sieciowego: skrypt i rozszerzenie rozmawiają lokalnie przez Chrome Native Messaging.

`bridge.py send` zapisuje jedną operację dla dokładnego adresu uzgodnionego w lokalnej konfiguracji. Rozszerzenie jest nieaktywne do ręcznego uzbrojenia na tej karcie; potem użytkownik może wrócić do innej karty. Jedno uzbrojenie pozwala na najwyżej jedną próbę przez dwie minuty. Karta musi być otwarta, nieaktywna i jednoznaczna. Zajęty kompozytor, istniejący szkic, konflikt kart i zmiana adresu nie powodują ponowienia.

- `CLICKED_UNVERIFIED`: rozszerzenie nacisnęło zwykły przycisk wysłania; **to nie dowód odbioru**. Do odbioru na żywo potrzeba odpowiedzi lub niezależnego statusu konkretnego czatu.
- `NOT_SENT`: kontrola przed kliknięciem odmówiła. `UNKNOWN`: po przejęciu zlecenia nie da się potwierdzić efektu. Nie ponawiaj w ciemno; w części przypadków szkic mógł pozostać w kompozytorze.
- `QUEUED`: skrypt przyjął treść, lecz rozszerzenie nie przejęło zlecenia. Niezaczęte zlecenie można anulować lub pozostawić do wygaśnięcia (90 s). Uzbrojony host sam nie przyjmuje wiadomości z Internetu.

## Testy

```sh
node cc-lite/test_bridge.cjs
# Opcjonalnie: Python + Playwright i pełny Chromium obsługujący rozszerzenia:
CHROMIUM_BIN=/ścieżka/do/chromium python3 cc-lite/test_chromium.py
```

Pierwszy test używa rzeczywistego CLI, SQLite i ramek Native Messaging oraz uruchamia produkcyjny worker z kontrolowaną atrapą Chrome. Drugi ładuje rozszerzenie w odrębnym profilu pełnego Chromium i wysyła wyłącznie do lokalnego testowego kompozytora. Nie używa konta ChatGPT.

## Osobny pilotaż na Windows (jeszcze nie uruchomiony)

Wymaga zgody na rejestrację osobnego komponentu w bieżącym koncie Windows, instalację rozszerzenia i próbę w jednym przeznaczonym do tego czacie. Żaden test lokalny nie dowodzi, że bieżący Chrome i ChatGPT dopuszczą tę konkretną wysyłkę. Jeśli Chrome, narzędzie albo serwis odmawia dostępu, zakończ próbę. Nie zmieniaj reguł dostępu, nie dotykaj głównego CC.

1. Wyznacz osobny katalog stanu z dostępem dla swojego konta, np. `D:\Clementine-CC-Lite-State`. Podaj dokładny URL istniejącego, zatwierdzonego czatu w postaci `https://chatgpt.com/c/<UUID>`. Dla lokalnej próby użyj bez `--live` wyłącznie `http://127.0.0.1:<port>/fixture/<nazwa>`.
2. Załaduj **tylko** katalog `cc-lite/extension` jako osobne rozszerzenie w trybie deweloperskim Chrome i sprawdź jego ID na stronie rozszerzeń. Nie podmieniaj obecnego rozszerzenia CC.
3. Uruchom z katalogu repozytorium (zastąp wartości w nawiasach ostrych; plik wiadomości ma być UTF‑8 bez BOM):

```powershell
python cc-lite/bridge.py --state D:\Clementine-CC-Lite-State init --live "<URL>"
python cc-lite/register_host.py --state D:\Clementine-CC-Lite-State --extension-id "<ID>"
```

4. W uzgodnionej karcie kliknij ikonę CC Lite, udziel wąskiego dostępu Chrome do właściwej strony i przejdź do innej karty. `ON` oznacza uzbrojenie; następne kliknięcie ikony przed przejęciem zlecenia rozbraja.
5. Użyj poniższych poleceń, a odbiór sprawdź niezależnie. Bez automatycznych ponowień. Na koniec usuń rozszerzenie lub wyrejestruj wyłącznie ten host poleceniem `register_host.py --state ... --unregister`.

```powershell
python cc-lite/bridge.py --state D:\Clementine-CC-Lite-State send --file "<ścieżka-do-pliku-UTF8>"
python cc-lite/bridge.py --state D:\Clementine-CC-Lite-State status "<ID-zlecenia>"
```

Adres, treść i ustawienia nie trafiają do repozytorium. Nie zapisuj katalogu stanu w publicznym repo, synchronizowanym folderze ani w profilu głównego CC. Treść potrzebna do doręczenia jest przechowywana przejściowo w lokalnej bazie, nie pojawia się w wyniku `status`.

Potwierdzenie: [GitHub Actions 47507082844](https://github.com/SirRosa/Clementine-CC/actions/runs/47507082844) zaliczył test Native Messaging oraz rzeczywistej dostawy wyłącznie do lokalnej atrapy w nieaktywnej karcie Chromium. Aktywna karta nie zmieniła się; szkic pozostał nietknięty. Przebieg nie obejmował Windows ani zalogowanego ChatGPT.
