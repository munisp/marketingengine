/**
 * Voices people can choose for narration (voice clips, talking presenters and final videos) when media is made on our
 * own servers. Two engines:
 *   piper -> the Piper service (PIPER_URL), American English
 *   naija -> the Nigerian speech service on ghana (NAIJA_SPEECH_URL): YarnGPT voices with a Nigerian accent, and
 *            Yorùbá, Igbo and Hausa speakers. Pidgin is spoken by a Nigerian English speaker reading Pidgin text,
 *            which sounds more natural than the service's own Pidgin model.
 * A voice whose language is not English speaks text in that language, so narration written in English is translated
 * first (see translateNarration in the video router).
 */
export type NarrationLanguage = "en" | "pcm" | "yo" | "ig" | "ha";

export type VoiceChoice = {
  id: string;
  label: string;
  language: NarrationLanguage;
  gender: "woman" | "man";
  engine: "piper" | "naija";
  /** voice name sent to the engine */
  engineVoice: string;
  /** language code sent to the engine */
  engineLanguage: string;
};

export const narrationLanguageNames: Record<NarrationLanguage, string> = {
  en: "English",
  pcm: "Nigerian Pidgin",
  yo: "Yorùbá",
  ig: "Igbo",
  ha: "Hausa",
};

export const voiceChoices: readonly VoiceChoice[] = [
  { id: "ng-en-idera", label: "Idera · Nigerian English, woman", language: "en", gender: "woman", engine: "naija", engineVoice: "idera", engineLanguage: "en" },
  { id: "ng-en-chinenye", label: "Chinenye · Nigerian English, woman", language: "en", gender: "woman", engine: "naija", engineVoice: "chinenye", engineLanguage: "en" },
  { id: "ng-en-zainab", label: "Zainab · Nigerian English, woman", language: "en", gender: "woman", engine: "naija", engineVoice: "zainab", engineLanguage: "en" },
  { id: "ng-en-jude", label: "Jude · Nigerian English, man", language: "en", gender: "man", engine: "naija", engineVoice: "jude", engineLanguage: "en" },
  { id: "ng-en-emma", label: "Emma · Nigerian English, man", language: "en", gender: "man", engine: "naija", engineVoice: "emma", engineLanguage: "en" },
  { id: "ng-en-umar", label: "Umar · Nigerian English, man", language: "en", gender: "man", engine: "naija", engineVoice: "umar", engineLanguage: "en" },
  { id: "ng-en-osagie", label: "Osagie · Nigerian English, man", language: "en", gender: "man", engine: "naija", engineVoice: "osagie", engineLanguage: "en" },
  { id: "pcm-idera", label: "Idera · Nigerian Pidgin, woman", language: "pcm", gender: "woman", engine: "naija", engineVoice: "idera", engineLanguage: "en" },
  { id: "pcm-jude", label: "Jude · Nigerian Pidgin, man", language: "pcm", gender: "man", engine: "naija", engineVoice: "jude", engineLanguage: "en" },
  { id: "yo-woman", label: "Yorùbá, woman", language: "yo", gender: "woman", engine: "naija", engineVoice: "yoruba_female1", engineLanguage: "yo" },
  { id: "yo-man", label: "Yorùbá, man", language: "yo", gender: "man", engine: "naija", engineVoice: "yoruba_male2", engineLanguage: "yo" },
  { id: "ig-woman", label: "Igbo, woman", language: "ig", gender: "woman", engine: "naija", engineVoice: "igbo_female1", engineLanguage: "ig" },
  { id: "ig-man", label: "Igbo, man", language: "ig", gender: "man", engine: "naija", engineVoice: "igbo_male2", engineLanguage: "ig" },
  { id: "ha-woman", label: "Hausa, woman", language: "ha", gender: "woman", engine: "naija", engineVoice: "hausa_female1", engineLanguage: "ha" },
  { id: "ha-man", label: "Hausa, man", language: "ha", gender: "man", engine: "naija", engineVoice: "hausa_male1", engineLanguage: "ha" },
  { id: "us-en-lessac", label: "Lessac · American English, woman", language: "en", gender: "woman", engine: "piper", engineVoice: "en_US-lessac-medium", engineLanguage: "en" },
];

/** Short, fixed sample lines for "Hear this voice" (welcome / thank you), one per language. */
export const voiceSampleText: Record<NarrationLanguage, string> = {
  en: "Hello, and welcome. Thank you for watching, and see you soon.",
  pcm: "How una dey? Welcome o. Thank you say una dey watch.",
  yo: "Ẹ káàbọ̀. Ẹ ṣé púpọ̀ fún wíwò.",
  ig: "Nnọọ. Daalụ nke ukwuu.",
  ha: "Barka da zuwa. Na gode sosai.",
};

/** The voice used when none is chosen: the one every earlier video used. */
export const defaultVoiceId = "us-en-lessac";

export function findVoice(id: string | undefined | null): VoiceChoice {
  return voiceChoices.find(voice => voice.id === id) ?? voiceChoices.find(voice => voice.id === defaultVoiceId)!;
}

/** Ready-made presenter looks; the person can still describe their own. */
export const presenterLooks: readonly { id: string; label: string; description: string; gender: "woman" | "man" }[] = [
  { id: "ng-woman-professional", label: "Nigerian woman, professional", gender: "woman", description: "a friendly Nigerian woman in her early thirties, natural hair neatly styled, smart blazer over a plain top" },
  { id: "ng-man-professional", label: "Nigerian man, professional", gender: "man", description: "a confident Nigerian man in his mid thirties, short neat haircut, open-collar shirt and plain jacket" },
  { id: "ng-woman-young", label: "Young Nigerian woman, casual", gender: "woman", description: "a cheerful young Nigerian woman in her early twenties, braided hair, bright casual top" },
  { id: "ng-man-young", label: "Young Nigerian man, casual", gender: "man", description: "a friendly young Nigerian man in his early twenties, low fade haircut, plain casual t-shirt" },
  { id: "ng-woman-gele", label: "Nigerian woman, gele and ankara", gender: "woman", description: "a warm Nigerian woman in her forties wearing a colourful gele head wrap and ankara print outfit" },
  { id: "ng-man-agbada", label: "Nigerian man, kaftan", gender: "man", description: "a respected Nigerian man in his fifties wearing a plain embroidered kaftan and cap" },
  { id: "ng-woman-hijab", label: "Northern Nigerian woman, hijab", gender: "woman", description: "a smiling Northern Nigerian woman in her late twenties wearing a softly coloured hijab" },
  { id: "ng-man-northern", label: "Northern Nigerian man, babban riga", gender: "man", description: "a friendly Northern Nigerian man in his forties wearing a white babban riga and cap" },
];
