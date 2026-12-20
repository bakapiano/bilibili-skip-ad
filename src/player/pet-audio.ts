import type { ControllerSettings, PetAssets } from "./types.js";

export interface PetAudioController {
  stop: () => void;
  invalidateBuffers: () => void;
  play: (preferences: Partial<ControllerSettings>) => void;
  close: () => void;
}

export function createPetAudio(
  assets: PetAssets,
  lifetime: AbortController,
  isHidden: () => boolean,
): PetAudioController {
  let audioContext: AudioContext | undefined;
  let audioBuffers: Promise<AudioBuffer[]> | undefined;
  let audioGain: GainNode | undefined;
  let audioSources: AudioBufferSourceNode[] = [];
  let soundRevision = 0;

  function stop(): void {
    soundRevision++;
    for (const source of audioSources) {
      try {
        source.stop();
      } catch {
        /* A completed audio node is already stopped. */
      }
      source.disconnect();
    }
    audioSources = [];
    audioGain?.disconnect();
    audioGain = undefined;
  }

  function decodeUrls(ctx: AudioContext, urls: string[]): Promise<AudioBuffer[]> {
    const maxSec = assets.audioMaxSeconds || 10;
    return Promise.all(
      urls.map((url) => {
        const bytes = Uint8Array.from(atob(url.split(",")[1]), (letter) => letter.charCodeAt(0));
        return ctx.decodeAudioData(bytes.buffer).then((buffer) => {
          if (
            !Number.isFinite(buffer.duration) ||
            buffer.duration <= 0 ||
            buffer.duration > maxSec
          ) {
            throw new Error("Pet sound duration exceeds the playback limit");
          }
          return buffer;
        });
      }),
    );
  }

  function scheduleBuffers(ctx: AudioContext, buffers: AudioBuffer[], volume: number): void {
    const gain = ctx.createGain();
    audioGain = gain;
    gain.gain.value = volume / 100;
    gain.connect(ctx.destination);
    let when = ctx.currentTime;
    for (const [index, buffer] of buffers.entries()) {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.onended = () => {
        source.disconnect();
        audioSources = audioSources.filter((active) => active !== source);
        if (index === buffers.length - 1) {
          gain.disconnect();
          if (audioGain === gain) {
            audioGain = undefined;
          }
        }
      };
      source.start(when);
      audioSources.push(source);
      when += Math.max(0, buffer.duration - 0.04);
    }
  }

  function play(preferences: Partial<ControllerSettings>): void {
    stop();
    if (preferences.petSound === false || preferences.petVolume === 0 || !globalThis.AudioContext) {
      return;
    }
    const attempt = soundRevision;
    try {
      audioContext ||= new AudioContext();
      const ctx = audioContext;
      const resumed = ctx.resume();
      const urls = preferences.petAudio ? [preferences.petAudio] : assets.sounds;
      audioBuffers ||= decodeUrls(ctx, urls);
      Promise.all([resumed, audioBuffers])
        .then(([, buffers]) => {
          if (attempt !== soundRevision || lifetime.signal.aborted || isHidden()) {
            return;
          }
          scheduleBuffers(ctx, buffers, preferences.petVolume ?? 10);
        })
        .catch(() => {
          audioBuffers = undefined;
        });
    } catch {
      /* Optional click audio must not interrupt the player. */
    }
  }

  return {
    stop,
    invalidateBuffers() {
      stop();
      audioBuffers = undefined;
    },
    play,
    close() {
      stop();
      if (audioContext) {
        void audioContext.close().catch(() => {});
      }
    },
  };
}
