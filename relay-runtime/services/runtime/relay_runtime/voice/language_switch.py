"""Voice side of the conversation language (agent/language.py): which voice and recognition language to use, and
the Pipecat frames that switch them mid-call.

- Until the caller has chosen (the agent asks at the start), speech-to-text listens in the default language: a
  short answer like "Hindi" / "हिंदी" is recognised reliably that way (auto-detection is not, on two words).
- Once they choose, speech-to-text is set to that language and the voice switches to that language's voice:
  `languages.voices[code][tts kind]` if set, else Kokoro's default for the language, else the agent's voice
  (hosted voices such as Cartesia and ElevenLabs are multilingual).
- The greeting is spoken part by part, each part in its own language's voice ("…How can I help? / क्या आप …").
"""

from __future__ import annotations

from pipecat.frames.frames import Frame, STTUpdateSettingsFrame, TTSSpeakFrame, TTSUpdateSettingsFrame
from pipecat.services.settings import STTSettings, TTSSettings
from pipecat.transcriptions.language import Language

from relay_runtime.agent.definition import AgentDefinition
from relay_runtime.agent.language import info


def base_language(definition: AgentDefinition) -> str:
    """The language the agent's own voice is set up for (voice.language, e.g. en-US -> en)."""
    return definition.voice.language.split("-")[0].lower() or "en"


def voice_for(definition: AgentDefinition, code: str, tts_kind: str) -> str | None:
    chosen = definition.languages.voices.get(code, {}).get(tts_kind)
    if chosen:
        return chosen
    if code == base_language(definition):
        return definition.voice.voices.get(tts_kind) or (info(code).kokoro_voice if tts_kind == "kokoro" else None)
    if tts_kind == "kokoro":
        return info(code).kokoro_voice  # Kokoro voices are per language
    return definition.voice.voices.get(tts_kind)  # hosted voices are multilingual


def _language(code: str) -> Language | None:
    try:
        return Language(code)
    except ValueError:
        return None


def tts_frame(definition: AgentDefinition, code: str, tts_kind: str) -> TTSUpdateSettingsFrame:
    delta = TTSSettings(language=_language(code))
    voice = voice_for(definition, code, tts_kind)
    if voice:
        delta.voice = voice
    return TTSUpdateSettingsFrame(delta=delta)


def stt_frame(code: str | None) -> STTUpdateSettingsFrame:
    """None = auto-detect (while the caller hasn't chosen)."""
    return STTUpdateSettingsFrame(delta=STTSettings(language=_language(code) if code else None))


def greeting_frames(
    definition: AgentDefinition, parts: list[tuple[str, str]], tts_kind: str, end_language: str
) -> list[Frame]:
    """Speak each greeting part in its language's voice, then leave the voice on `end_language`."""
    frames: list[Frame] = []
    current = None
    for code, text in parts:
        if code != current:
            frames.append(tts_frame(definition, code, tts_kind))
            current = code
        frames.append(TTSSpeakFrame(text))
    if current != end_language:
        frames.append(tts_frame(definition, end_language, tts_kind))
    return frames
