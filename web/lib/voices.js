// The computer voices offered for scripts and links: Microsoft's free ones, the
// same names edge-tts uses. The first of each language is used when none is chosen
// (DEFAULT_VOICES in tools/step1_audio_and_captions.py). Each has a sample in
// public/voices/; make them with  python tools/voice_preview.py --web
export const VOICES = {
  en: [
    { id: "en-US-AndrewNeural", name: "Andrew", from: "US, warm", sex: "male" },
    { id: "en-US-BrianNeural", name: "Brian", from: "US, casual", sex: "male" },
    { id: "en-US-ChristopherNeural", name: "Christopher", from: "US, serious", sex: "male" },
    { id: "en-US-GuyNeural", name: "Guy", from: "US, lively", sex: "male" },
    { id: "en-US-AvaNeural", name: "Ava", from: "US, expressive", sex: "female" },
    { id: "en-US-EmmaNeural", name: "Emma", from: "US, cheerful", sex: "female" },
    { id: "en-US-JennyNeural", name: "Jenny", from: "US, friendly", sex: "female" },
    { id: "en-US-AriaNeural", name: "Aria", from: "US, confident", sex: "female" },
  ],
  es: [
    { id: "es-MX-JorgeNeural", name: "Jorge", from: "Mexico", sex: "male" },
    { id: "es-US-AlonsoNeural", name: "Alonso", from: "US", sex: "male" },
    { id: "es-ES-AlvaroNeural", name: "Álvaro", from: "Spain", sex: "male" },
    { id: "es-CO-GonzaloNeural", name: "Gonzalo", from: "Colombia", sex: "male" },
    { id: "es-MX-DaliaNeural", name: "Dalia", from: "Mexico", sex: "female" },
    { id: "es-US-PalomaNeural", name: "Paloma", from: "US", sex: "female" },
    { id: "es-ES-ElviraNeural", name: "Elvira", from: "Spain", sex: "female" },
    { id: "es-CO-SalomeNeural", name: "Salomé", from: "Colombia", sex: "female" },
  ],
  ur: [
    { id: "ur-PK-AsadNeural", name: "Asad", from: "Pakistan", sex: "male" },
    { id: "ur-IN-SalmanNeural", name: "Salman", from: "India", sex: "male" },
    { id: "ur-PK-UzmaNeural", name: "Uzma", from: "Pakistan", sex: "female" },
    { id: "ur-IN-GulNeural", name: "Gul", from: "India", sex: "female" },
  ],
};
