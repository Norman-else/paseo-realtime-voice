export interface GlobalAudioOwnerControls {
  stop: () => Promise<void> | void;
  toggleMute: () => void;
  toggleCall: () => Promise<void> | void;
}

interface ActiveOwnerEntry {
  token: symbol;
  hostId: string;
  controls: GlobalAudioOwnerControls;
}

export class AudioCoordinator {
  private active: ActiveOwnerEntry | null = null;

  getActiveHostId(): string | null {
    return this.active?.hostId ?? null;
  }

  async claim(hostId: string, controls: GlobalAudioOwnerControls): Promise<() => void> {
    const previous = this.active;
    const token = Symbol(hostId);
    this.active = { token, hostId, controls };

    if (previous) {
      try {
        await previous.controls.stop();
      } catch {
        // Previous host cleanup error must not block new host takeover.
      }
    }

    return () => {
      if (this.active?.token === token) {
        this.active = null;
      }
    };
  }

  async invokeControl(action: "toggle-mute" | "toggle-call"): Promise<boolean> {
    if (!this.active) return false;
    if (action === "toggle-mute") {
      this.active.controls.toggleMute();
      return true;
    }
    await this.active.controls.toggleCall();
    return true;
  }
}

const GLOBAL_KEY = "__paseoRealtimeVoiceAudioCoordinator";

export function getSharedAudioCoordinator(): AudioCoordinator {
  const holder = globalThis as Record<string, unknown>;
  const existing = holder[GLOBAL_KEY];
  if (
    existing &&
    typeof existing === "object" &&
    typeof (existing as AudioCoordinator).claim === "function" &&
    typeof (existing as AudioCoordinator).invokeControl === "function"
  ) {
    return existing as AudioCoordinator;
  }
  const created = new AudioCoordinator();
  holder[GLOBAL_KEY] = created;
  return created;
}
