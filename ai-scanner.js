let scannedCardsBuffer = [];
let isAiScanRunning = false;

document.addEventListener('DOMContentLoaded', () => {
  const fileInput = document.getElementById('vocab-image-input');
  const importButton = document.getElementById('import-scanned-btn');

  if (!fileInput || !importButton) return;
  importButton.disabled = true;

  fileInput.addEventListener('change', async event => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;

    fileInput.disabled = true;
    try {
      await handleImageScan(files);
    } finally {
      fileInput.value = '';
      fileInput.disabled = false;
    }
  });

  importButton.addEventListener('click', () => {
    if (!scannedCardsBuffer.length) return;
    if (typeof window.importAiScannedCards !== 'function') {
      setStatus('Der Import in die Vokabelliste ist nicht verfügbar.', true);
      return;
    }

    try {
      saveToYourVocabApp(scannedCardsBuffer);
      scannedCardsBuffer = [];
      document.getElementById('scan-preview-container').style.display = 'none';
      setStatus('Vokabeln erfolgreich hinzugefügt!');
    } catch (error) {
      console.error('Scanned vocabulary could not be imported:', error);
      setStatus(`Vokabeln konnten nicht übernommen werden: ${error.message || error}`, true);
    }
  });
});

function saveToYourVocabApp(newCards) {
  if (typeof window.importAiScannedCards !== 'function') {
    throw new Error('Der Import in die Vokabelliste ist nicht verfügbar.');
  }
  window.importAiScannedCards(newCards);
}

function setStatus(message, isError = false) {
  const element = document.getElementById('scan-status');
  if (!element) return;
  element.textContent = message;
  element.classList.toggle('is-error', isError);
}

function compressImageToBase64(file, maxWidth = 1500, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = event => {
      const image = new Image();
      image.onload = () => {
        let { width, height } = image;
        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) {
          reject(new Error('Bild konnte nicht verarbeitet werden.'));
          return;
        }
        context.drawImage(image, 0, 0, width, height);

        try {
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          resolve(dataUrl.slice(dataUrl.indexOf(',') + 1));
        } catch (error) {
          reject(new Error(`Bild konnte nicht komprimiert werden: ${error.message || error}`));
        }
      };
      image.onerror = () => reject(new Error('Bild konnte nicht geladen werden.'));
      if (typeof event.target.result !== 'string') {
        reject(new Error('Datei konnte nicht gelesen werden.'));
        return;
      }
      image.src = event.target.result;
    };
    reader.onerror = () => reject(new Error('Datei konnte nicht gelesen werden.'));
    reader.readAsDataURL(file);
  });
}

const GEMINI_SCAN_PROMPT = `
Du bist ein präziser Vokabel-Scanner für Schulbücher (Englisch / Deutsch).
Analysiere das Foto der Buchseite unabhängig vom Layout (2-spaltig, 3-spaltig, Kästen oder Tabellen).
Extrahiere ALLE Vokabeleinträge als JSON-Array.

Regeln:
- "en": Englisches Stichwort / Phrase (ohne Lautschrift).
- "de": Deutsche Übersetzung(en).
- "phonetic": Lautschrift falls vorhanden (z.B. "/əˈbɒlɪʃ/"), sonst "".
- "definition": Englische Erklärung/Definition falls im Buch vorhanden, sonst "".
- "example": Beispielsatz aus dem Buch falls vorhanden, sonst "".
- "synonyms": Array von Synonymen / gleicher Bedeutung (erkennbar an "=", "syn.", "similar to"), sonst [].
- "antonyms": Array von Gegenteilen (erkennbar an "≠", "opp.", "opposite", "ant."), sonst [].
- "notes": Wortart oder Zusatzinfos (z.B. "v.", "adj.", "infml.", "BE/AE"), sonst "".
- Ignoriere Seitenzahlen, Überschriften ohne Vokabelbezug und reine Aufgabenstellungen.

Gib ausschließlich ein valides JSON-Array mit Objekten nach diesem Schema zurück:
[
  {
    "en": "string",
    "de": "string",
    "phonetic": "string",
    "definition": "string",
    "example": "string",
    "synonyms": ["string"],
    "antonyms": ["string"],
    "notes": "string"
  }
]`;

async function scanSingleImage(file, index, total) {
  if (!file.type.startsWith('image/')) {
    throw new Error('Datei ist kein Bild.');
  }

  const progressLabel = total > 1 ? `Bild ${index + 1} von ${total}: ` : '';
  setStatus(`${progressLabel}wird auf max. 1500 px Breite optimiert …`);
  const base64Image = await compressImageToBase64(file);

  setStatus(`${progressLabel}KI analysiert Buchseite (Spalten, Beispiele, Gegenteile) …`);
  const requestBody = {
    contents: [{
      parts: [
        { text: GEMINI_SCAN_PROMPT },
        { inline_data: { mime_type: 'image/jpeg', data: base64Image } }
      ]
    }],
    generationConfig: {
      responseMimeType: 'application/json',
      temperature: 0.1
    }
  };
  const response = await fetch('/api/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(requestBody)
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    if (response.status === 404) {
      throw new Error('Cloudflare Pages Function /api/scan nicht gefunden. Prüfe das Deployment oder starte lokal mit „npx wrangler pages dev .“.');
    }
    throw new Error(errorData.error?.message || `API-Fehler (${response.status})`);
  }

  const data = await response.json();
  let rawText = data.candidates?.[0]?.content?.parts
    ?.find(part => typeof part.text === 'string')?.text || '[]';
  rawText = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();

  const parsedCards = JSON.parse(rawText);
  if (!Array.isArray(parsedCards)) {
    throw new Error('Gemini hat keine gültige Vokabelliste zurückgegeben.');
  }

  return parsedCards
    .filter(card => card && typeof card.en === 'string' && typeof card.de === 'string')
    .map(card => ({
      en: card.en.trim(),
      de: card.de.trim(),
      phonetic: typeof card.phonetic === 'string' ? card.phonetic.trim() : '',
      definition: typeof card.definition === 'string' ? card.definition.trim() : '',
      example: typeof card.example === 'string' ? card.example.trim() : '',
      synonyms: Array.isArray(card.synonyms)
        ? card.synonyms.filter(item => typeof item === 'string').map(item => item.trim()).filter(Boolean)
        : [],
      antonyms: Array.isArray(card.antonyms)
        ? card.antonyms.filter(item => typeof item === 'string').map(item => item.trim()).filter(Boolean)
        : [],
      notes: typeof card.notes === 'string' ? card.notes.trim() : ''
    }))
    .filter(card => card.en && card.de)
    .slice(0, 250);
}

async function handleImageScan(files) {
  if (isAiScanRunning) return;
  const imageFiles = Array.from(files);
  if (!imageFiles.length) return;

  scannedCardsBuffer = [];
  document.getElementById('import-scanned-btn').disabled = true;
  document.getElementById('scan-preview-container').style.display = 'none';

  isAiScanRunning = true;
  const fileInput = document.getElementById('vocab-image-input');
  const importButton = document.getElementById('import-scanned-btn');
  fileInput.disabled = true;
  importButton.disabled = true;

  const scannedCards = [];
  const failedFiles = [];
  let successfullyScannedFiles = 0;

  try {
    for (let index = 0; index < imageFiles.length; index++) {
      const file = imageFiles[index];
      try {
        scannedCards.push(...await scanSingleImage(file, index, imageFiles.length));
        successfullyScannedFiles++;
      } catch (error) {
        console.error(`AI vocabulary scan failed for "${file.name}":`, error);
        failedFiles.push(`${file.name}: ${error.message || error}`);
      }
    }

    scannedCardsBuffer = scannedCards;

    if (scannedCardsBuffer.length) {
      renderPreview(scannedCardsBuffer);
      const imageSummary = imageFiles.length > 1
        ? ` aus ${successfullyScannedFiles} von ${imageFiles.length} Bildern`
        : '';
      const errorSummary = failedFiles.length
        ? ` Fehler: ${failedFiles.join('; ')}`
        : '';
      setStatus(
        `${scannedCardsBuffer.length} Vokabeln erkannt${imageSummary}!${errorSummary}`,
        failedFiles.length > 0
      );
    } else {
      const errorSummary = failedFiles.length
        ? ` ${failedFiles.join('; ')}`
        : '';
      setStatus(`Keine Vokabeln auf den ausgewählten Bildern erkannt.${errorSummary}`, true);
    }
  } catch (error) {
    console.error('AI batch scan failed:', error);
    setStatus(`Der KI-Scan ist fehlgeschlagen: ${error.message || error}`, true);
  } finally {
    isAiScanRunning = false;
    fileInput.disabled = false;
    importButton.disabled = scannedCardsBuffer.length === 0;
  }
}

function renderPreview(cards) {
  const container = document.getElementById('scan-preview-container');
  const list = document.getElementById('scan-preview-list');
  list.replaceChildren();

  cards.forEach((card, index) => {
    const row = document.createElement('div');
    row.className = 'preview-item';

    const main = document.createElement('div');
    main.className = 'preview-item-main';
    const front = document.createElement('strong');
    front.textContent = card.en;
    const arrow = document.createElement('span');
    arrow.textContent = '→';
    const back = document.createElement('strong');
    back.textContent = card.de;
    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'vt-btn vt-btn-sm';
    removeButton.textContent = '✕';
    removeButton.setAttribute('aria-label', `${card.en} entfernen`);
    removeButton.addEventListener('click', () => {
      scannedCardsBuffer.splice(index, 1);
      renderPreview(scannedCardsBuffer);
      if (!scannedCardsBuffer.length) {
        setStatus('Keine Vokabeln mehr in der Vorschau.');
      } else {
        const count = scannedCardsBuffer.length;
        setStatus(`${count} ${count === 1 ? 'Vokabel' : 'Vokabeln'} in der Vorschau.`);
      }
    });
    main.append(front, arrow, back, removeButton);
    row.appendChild(main);

    const extraParts = [
      card.phonetic && `Lautschrift: ${card.phonetic}`,
      card.notes,
      card.example && `Beispiel: "${card.example}"`,
      card.definition && `Definition: ${card.definition}`,
      card.synonyms.length && `= ${card.synonyms.join(', ')}`,
      card.antonyms.length && `≠ ${card.antonyms.join(', ')}`
    ].filter(Boolean);
    if (extraParts.length) {
      const extra = document.createElement('small');
      extra.className = 'preview-item-extra';
      extra.textContent = extraParts.join(' | ');
      row.appendChild(extra);
    }
    list.appendChild(row);
  });

  container.style.display = cards.length ? 'block' : 'none';
  document.getElementById('import-scanned-btn').disabled = !cards.length;
}