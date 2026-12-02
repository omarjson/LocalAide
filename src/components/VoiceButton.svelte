<script lang="ts">
  // Push to talk: hold to record, release to transcribe. Live models show
  // text while you speak; local and batch models transcribe on release.
  import { onDestroy, onMount } from "svelte";
  import { fly } from "svelte/transition";
  import Icon from "./Icon.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { Recorder, bytesToBase64, micErrorMessage, wavPeak, SILENCE_PEAK } from "../lib/audio";
  import { showToast } from "../lib/toast.svelte";
  import { dur, motion } from "../lib/motion";
  import { deliveryOf, voice } from "../lib/voice.svelte";
  import { grantVoicePermission, revokeVoicePermission, voiceGrantState, watchVoiceGrant } from "../lib/voiceGrant.svelte";

  interface Props {
    /** The transcript, after cleanup when it is on. */
    onText: (text: string, info: { online: boolean; model: string }) => void;
    disabled?: boolean;
    /** Where the recording panel opens. */
    placement?: "above" | "below";
    /** Which edge of the button the panel lines up with. */
    align?: "start" | "end";
  }
  let { onText, disabled = false, placement = "above", align = "start" }: Props = $props();

  type Phase = "idle" | "ask" | "starting" | "recording" | "transcribing" | "tidying";
  let phase = $state<Phase>("idle");
  let levels = $state<number[]>(Array(32).fill(0));
  let started = 0;
  let elapsed = $state(0);
  let interim = $state("");
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let recorder: Recorder | null = null;
  let session: string | null = null;
  let liveDone: ((text: string) => void) | null = null;
  let liveText = "";
  // A live session that already failed (bad key, refused connection) has
  // shown its real error; the empty transcript at the end must not replace
  // it with "No speech was heard".
  let liveFailed = false;
  let tick: ReturnType<typeof setInterval> | null = null;
  let errorTimer: ReturnType<typeof setTimeout> | null = null;

  // Voice consent (slice 7, GOAT voiceConsent): one grant for this
  // computer, stored and revocation-aware. No grant → ask first; revoked
  // → the button stays disabled with the reason.
  const grantStatus = $derived(voiceGrantState.status);
  const revoked = $derived(grantStatus === "revoked");
  onMount(() => watchVoiceGrant());

  const model = $derived(voice.settings?.model ?? "stt-whisper-tiny");
  const delivery = $derived(deliveryOf(model));

  const fail = (message: string) => {
    error = message;
    phase = "idle";
    if (errorTimer) clearTimeout(errorTimer);
    errorTimer = setTimeout(() => (error = null), 6000);
    // The panel sits inside the composer and can be clipped; a toast makes
    // sure a failure is never invisible.
    showToast(message, "error");
  };

  const pushLevel = (v: number) => {
    levels = [...levels.slice(1), v];
  };

  const begin = async () => {
    if (disabled || phase !== "idle") return;
    if (revoked) {
      fail("Microphone access was revoked. Re-allow it in Settings → Voice.");
      return;
    }
    if (grantStatus !== "granted") {
      // No grant yet: ask first, before the microphone ever opens.
      error = null;
      phase = "ask";
      return;
    }
    error = null;
    interim = "";
    liveText = "";
    liveFailed = false;
    phase = "starting";
    try {
      recorder = new Recorder();
      if (delivery === "live") {
        try {
          session = await api.voiceLiveStart((e) => {
            if (e.type === "interim" || e.type === "final") interim = e.text;
            if (e.type === "final") liveText = e.text;
            if (e.type === "done") liveDone?.(e.text || liveText);
            if (e.type === "error") {
              liveFailed = true;
              liveDone?.("");
              fail(e.message);
            }
          });
        } catch (e: unknown) {
          // A missing key, Local only, or a live model that cannot start
          // is a settings problem, not a microphone problem — say so
          // instead of blaming the mic for it.
          recorder = null;
          fail(`Live voice is not available: ${errorMessage(e)}`);
          return;
        }
        const s = session;
        await recorder.start(pushLevel, (pcm) => void api.voiceLivePush(s, bytesToBase64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength))).catch(() => {}));
      } else {
        await recorder.start(pushLevel);
      }
      started = performance.now();
      elapsed = 0;
      tick = setInterval(() => (elapsed = (performance.now() - started) / 1000), 100);
      phase = "recording";
    } catch (e: unknown) {
      recorder = null;
      const name = (e as { name?: string })?.name;
      if (name === "NotAllowedError") {
        // The browser refused the microphone: that revokes the grant, so
        // the button shows the reason instead of asking again next time.
        revokeVoicePermission();
      }
      fail(micErrorMessage(e));
      if (session) void api.voiceLiveStop(session);
      session = null;
    }
  };

  /** The user allowed the microphone from the ask panel: grant, then let
   *  them hold the button again — recording must only run while held. */
  const allowMic = () => {
    if (!grantVoicePermission()) {
      fail("The microphone permission could not be saved. Try again.");
      return;
    }
    phase = "idle";
    notice = "Microphone allowed — click the button to talk.";
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice = null), 3000);
  };

  const end = async () => {
    if (phase === "starting") {
      // Released before the microphone opened: stop as soon as it is ready.
      const wait = setInterval(() => {
        if (phase !== "starting") {
          clearInterval(wait);
          if (phase === "recording") void end();
        }
      }, 50);
      return;
    }
    if (phase !== "recording" || !recorder) return;
    if (tick) clearInterval(tick);
    const r = recorder;
    recorder = null;
    phase = "transcribing";
    try {
      let text = "";
      let online = delivery !== "local";
      if (delivery === "live" && session) {
        const s = session;
        session = null;
        const done = new Promise<string>((resolve) => {
          liveDone = resolve;
          setTimeout(() => resolve(liveText), 8000);
        });
        await r.stop((pcm) => void api.voiceLivePush(s, bytesToBase64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength))).catch(() => {}));
        await api.voiceLiveStop(s);
        text = (await done).trim();
        liveDone = null;
      } else {
        const rec = await r.stop();
        if (rec.seconds < 0.3) {
          fail("That was too short. Hold the button while you speak.");
          return;
        }
        // Silence is not "no speech": the microphone stream opened but
        // carried nothing — on a Mac that is the mic permission, not the
        // speaker. Sending silence to the engine just comes back empty.
        if (wavPeak(rec.wav) <= SILENCE_PEAK) {
          fail("The microphone did not pick up any sound. On a Mac, check System Settings → Privacy & Security → Microphone, and that the right input is selected in sound settings.");
          return;
        }
        let t;
        try {
          t = await api.transcribe(bytesToBase64(rec.wav));
        } catch (e: unknown) {
          fail(`Speech to text is not available: ${errorMessage(e)}`);
          return;
        }
        text = t.text.trim();
        online = t.online;
      }
      if (!text) {
        if (!liveFailed) fail("No speech was heard. Try again a little closer to the microphone.");
        return;
      }
      if (voice.settings?.cleanup) {
        phase = "tidying";
        const c = await api.voiceCleanup(text);
        text = c.text;
      }
      phase = "idle";
      onText(text, { online, model });
    } catch (e: unknown) {
      fail(errorMessage(e));
    }
  };

  // Press and hold to talk, or tap once to start and tap again to send. A
  // press longer than HOLD_MS acts as hold-to-talk (release sends); a short
  // one leaves the recording running. A plain click used to start and stop
  // at once, which looked like the button did nothing.
  const HOLD_MS = 500;
  let downAt = 0;
  const press = () => {
    if (phase === "recording") {
      downAt = 0;
      void end();
      return;
    }
    if (phase !== "idle") return;
    downAt = Date.now();
    void begin();
  };
  const release = () => {
    if (downAt > 0 && Date.now() - downAt >= HOLD_MS) void end();
    downAt = 0;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.key === " " || e.key === "Enter") && !e.repeat) {
      e.preventDefault();
      press();
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      release();
    }
  };

  onDestroy(() => {
    if (tick) clearInterval(tick);
    if (noticeTimer) clearTimeout(noticeTimer);
    recorder?.cancel();
    if (session) void api.voiceLiveStop(session);
  });

  const busy = $derived(phase === "transcribing" || phase === "tidying");
  const label = $derived(
    phase === "recording" ? "Click again (or release) to send" : phase === "transcribing" ? "Transcribing…" : phase === "tidying" ? "Tidying the text…" : phase === "starting" ? "Opening the microphone…" : "Click or hold to talk",
  );
</script>

<div class="relative">
  <button
    type="button"
    class={`mic ${phase === "recording" ? "mic-on" : ""}`}
    aria-label="Voice input"
    aria-pressed={phase === "recording"}
    title={revoked ? "Microphone access was revoked — re-allow it in Settings → Voice" : grantStatus !== "granted" ? "Voice input — the microphone asks first" : delivery === "local" ? "Click or hold to talk (transcribed on this computer)" : "Click or hold to talk (sent to an online model)"}
    disabled={disabled || busy || revoked}
    onpointerdown={(e) => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); press(); }}
    onpointerup={release}
    onpointercancel={release}
    onkeydown={onKeyDown}
    onkeyup={onKeyUp}
    oncontextmenu={(e) => e.preventDefault()}
  >
    {#if busy}<span class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true"></span>{:else}<Icon name="mic" class="h-4 w-4" />{/if}
  </button>

  {#if phase !== "idle" || error || notice}
    <div class={`panel ${placement === "above" ? "bottom-full mb-2" : "top-full mt-2"} ${align === "end" ? "panel-end" : ""}`} role="status" aria-live="polite" in:fly={{ y: placement === "above" ? 6 : -6, duration: dur(motion.base), easing: motion.enter }}>
      {#if error}
        <p class="flex items-start gap-2 text-sm text-rose-300"><Icon name="alert" class="mt-0.5 h-4 w-4 shrink-0" />{error}</p>
      {:else if notice}
        <p class="text-sm text-ink-200">{notice}</p>
      {:else if phase === "ask"}
        <p class="text-sm font-medium text-ink-100">Allow the microphone?</p>
        <p class="mt-1 text-[13px] leading-5 text-ink-400">LocalAide listens only while you are recording. {delivery === "local" ? "Transcription runs on this computer." : "Audio goes to the online model you picked."} You can revoke this any time in Settings → Voice.</p>
        <div class="mt-3 flex gap-2">
          <button type="button" class="ask-allow" onclick={() => allowMic()}>Allow microphone</button>
          <button type="button" class="ask-later" onclick={() => (phase = "idle")}>Not now</button>
        </div>
      {:else}
        <div class="flex items-center gap-3">
          <span class={`dot ${phase === "recording" ? "dot-on" : ""}`} aria-hidden="true"></span>
          <div class="wave" aria-hidden="true">
            {#each levels as l, i (i)}<span style={`transform:scaleY(${Math.max(0.08, Math.min(1, l)).toFixed(2)})`}></span>{/each}
          </div>
          <span class="w-12 text-right font-mono text-xs tabular-nums text-ink-300">{elapsed.toFixed(1)} s</span>
        </div>
        <div class="mt-2 flex items-center justify-between gap-3 text-xs">
          <span class="font-medium text-ink-100">{label}</span>
          <span class="text-ink-500">{delivery === "local" ? "On this computer" : delivery === "live" ? "Live · online" : "Online after you release"}</span>
        </div>
        {#if delivery === "live" && interim}
          <p class="mt-2 max-h-24 overflow-y-auto text-sm leading-6 text-ink-200" dir="auto">{interim}</p>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .mic {
    display: grid;
    height: 2rem;
    width: 2rem;
    place-items: center;
    border-radius: 0.6rem;
    color: var(--color-ink-400);
    touch-action: none;
    user-select: none;
    transition: background-color 150ms ease-out, color 150ms ease-out, transform 120ms ease-out;
  }
  .mic:hover:not(:disabled) {
    background: color-mix(in oklab, var(--color-veil) 6%, transparent);
    color: var(--color-ink-50);
  }
  .mic:disabled {
    opacity: 0.5;
  }
  .mic-on {
    background: var(--color-ember-600);
    color: var(--color-on-ember);
    transform: scale(1.06);
  }
  .mic-on:hover:not(:disabled) {
    background: var(--color-ember-500);
    color: var(--color-on-ember);
  }
  .panel {
    position: absolute;
    left: 0;
    z-index: 40;
    width: min(22rem, 80vw);
    border-radius: 0.75rem;
    border: 1px solid var(--color-edge);
    background: var(--color-ink-950);
    padding: 0.7rem 0.8rem;
  }
  .panel-end {
    left: auto;
    right: 0;
  }
  .ask-allow {
    border-radius: 0.5rem;
    background: var(--color-ember-500);
    padding: 0.4rem 0.8rem;
    font-size: 13px;
    font-weight: 600;
    color: var(--color-on-ember);
  }
  .ask-later {
    border-radius: 0.5rem;
    border: 1px solid var(--color-edge);
    padding: 0.4rem 0.8rem;
    font-size: 13px;
    color: var(--color-ink-200);
  }
  .wave {
    display: flex;
    flex: 1;
    height: 28px;
    align-items: center;
    gap: 2px;
  }
  .wave span {
    flex: 1;
    height: 100%;
    border-radius: 9999px;
    background: var(--color-ember-500);
    opacity: 0.85;
    transform-origin: center;
    transition: transform 60ms linear;
  }
  .dot {
    height: 8px;
    width: 8px;
    flex-shrink: 0;
    border-radius: 9999px;
    background: var(--color-ink-500);
  }
  .dot-on {
    background: #ef4444;
    animation: blink 1s steps(2, start) infinite;
  }
  @keyframes blink {
    to { visibility: hidden; }
  }
  @media (prefers-reduced-motion: reduce) {
    .dot-on {
      animation: none;
    }
  }
  :global([data-motion="off"]) .dot-on {
    animation: none;
  }
</style>
