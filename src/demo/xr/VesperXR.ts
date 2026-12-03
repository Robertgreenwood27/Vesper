import * as THREE from "three";
import { XRControllerModelFactory } from "three/examples/jsm/webxr/XRControllerModelFactory.js";
import { XRHandModelFactory } from "three/examples/jsm/webxr/XRHandModelFactory.js";
import type { EnclosureLayout } from "../../web/enclosureLayout";
import { XRAudio } from "./XRAudio";
import { HandWisp, JamSparks, KeeperEye } from "./XRSurprises";

/**
 * Step inside the jar.
 *
 * The habitat was always modelled in honest units: her legspan is 1.63 of
 * them, and the jar is built around her. In a headset one unit is one metre,
 * so at your natural size you are roughly a fortieth of a keeper — standing on
 * the substrate with a widow nearly two metres across living in the silk over
 * your head. Press Y and you grow back into the room; the jar shrinks onto a
 * desk in front of you (or, in passthrough, onto your real desk).
 */

export type XRMode = "vr" | "ar";

export interface XRStrand {
  readonly id: string;
  readonly particleIndices: ArrayLike<number>;
}

export interface XRParticleStore {
  readonly count: number;
  readonly positions: Float32Array;
}

export interface VesperXRHost {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly enclosure: EnclosureLayout;
  readonly particles: XRParticleStore;
  readonly strands: readonly XRStrand[];
  floorAt(x: number, z: number): number;
  spiderPosition(out: THREE.Vector3): boolean;
  suggestDestination(point: THREE.Vector3): void;
  /** A hand passing through silk: displace it, and let her feel it. */
  strum(particle: number, point: THREE.Vector3, direction: THREE.Vector3, strength: number): void;
  /** The hand left the silk; close the gesture for her memory. */
  endStrum(): void;
  offerMoth(): void;
  callHer(): void;
  toggleLight(): void;
  /** You've been noticed. The host decides whether she is free to look. */
  keeperNoticed(head: THREE.Vector3): void;
  /** Something is looking in through the glass. */
  eyeArrived(): void;
  status(): { name: string; state: string; activity: string };
  /** Vestige: whether it's playing, where in the song, and how lit the room is. */
  jam(): { active: boolean; time: string; mix: number };
  startJam(): void;
  stopJam(): void;
  onSessionChange(active: boolean, mode: XRMode | null): void;
  /** Set when the visitor came from somewhere (the museum): a way back, shown under the wrist panel. */
  readonly leave?: { label: string; go(): void };
}

/** One unit is one metre at bug scale; this is how big you get when you grow. */
const GIANT_SCALE = 36;
const TABLE_HEIGHT = 0.76;
const MOVE_SPEED = 1.6;
const FLOAT_SPEED = 1.3;
const SNAP_TURN = THREE.MathUtils.degToRad(30);
const TOUCH_RADIUS = 0.045; // metres, at your own scale
const POINT_TOLERANCE = THREE.MathUtils.degToRad(2.6);

interface HandState {
  readonly index: number;
  readonly ray: THREE.Group;
  readonly grip: THREE.Group;
  readonly hand: THREE.XRHandSpace;
  readonly laser: THREE.Line;
  source: XRInputSource | null;
  buttons: boolean[];
  selecting: boolean;
  grabbing: boolean;
  readonly grabWorld: THREE.Vector3;
  readonly touch: THREE.Vector3;
  readonly lastTouch: THREE.Vector3;
  hasTouch: boolean;
  readonly inside: Set<number>;
  lastStrumAt: number;
  hoverParticle: number;
  readonly hoverPoint: THREE.Vector3;
  /** pointing at the "back to the museum" tab on the other wrist */
  hoverLeave: boolean;
}

export class VesperXR {
  readonly dolly = new THREE.Group();
  private session: XRSession | null = null;
  private mode: XRMode | null = null;
  private audio: XRAudio | null = null;
  private readonly hands: HandState[] = [];
  private readonly reticle: THREE.Mesh;
  private readonly dragline: THREE.Line;
  private readonly plinth: THREE.Mesh;
  private readonly panel: THREE.Mesh;
  private readonly panelCanvas: HTMLCanvasElement;
  private readonly panelTexture: THREE.CanvasTexture;
  readonly eye: KeeperEye;
  readonly wisp: HandWisp;
  private readonly sparks: JamSparks;
  /** Set by the first press: the second one, soon after, starts the storm. */
  private jamConfirmUntil = 0;
  private readonly strandLength01: number[] = [];
  private readonly savedCamera = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
  private framesInSession = 0;
  private time = 0;
  private panelTimer = 0;
  private leaveTab: THREE.Mesh | null = null;
  private readonly leaveRay = new THREE.Raycaster();
  private noticeIn = 18;
  private strumQuietFor = 0;
  private snapArmed = true;
  private scale = 1;
  private transition: {
    elapsed: number;
    duration: number;
    fromScale: number;
    toScale: number;
    fromWorld: THREE.Vector3;
    toWorld: THREE.Vector3;
    anchor: THREE.Vector3;
    fromYaw: number;
    toYaw: number;
  } | null = null;

  // Scratch.
  private readonly head = new THREE.Vector3();
  private readonly headForward = new THREE.Vector3();
  private readonly headUp = new THREE.Vector3();
  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private readonly v3 = new THREE.Vector3();
  private readonly q1 = new THREE.Quaternion();
  private readonly center: THREE.Vector3;

  constructor(private readonly host: VesperXRHost) {
    const { renderer, scene, enclosure } = host;
    this.center = new THREE.Vector3(enclosure.centerX, 0, enclosure.centerZ);
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType("local-floor");
    renderer.xr.setFoveation(1);
    scene.add(this.dolly);

    // Every strand gets a note: long spans low, short spans high.
    const store = host.particles.positions;
    let longest = 0;
    const lengths = host.strands.map((strand) => {
      const a = strand.particleIndices[0] * 3;
      const b = strand.particleIndices[strand.particleIndices.length - 1] * 3;
      const length = Math.hypot(store[a] - store[b], store[a + 1] - store[b + 1], store[a + 2] - store[b + 2]);
      longest = Math.max(longest, length);
      return length;
    });
    for (const length of lengths) this.strandLength01.push(Math.sqrt(length / Math.max(longest, 1e-6)));

    const controllerModels = new XRControllerModelFactory();
    const handModels = new XRHandModelFactory();
    const laserGeometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
    for (let index = 0; index < 2; index += 1) {
      const ray = renderer.xr.getController(index);
      const grip = renderer.xr.getControllerGrip(index);
      const hand = renderer.xr.getHand(index);
      grip.add(controllerModels.createControllerModel(grip));
      hand.add(handModels.createHandModel(hand, "mesh"));
      const laser = new THREE.Line(
        laserGeometry,
        new THREE.LineBasicMaterial({ color: 0xbfd8ff, transparent: true, opacity: 0.35, depthWrite: false }),
      );
      laser.visible = false;
      ray.add(laser);
      this.dolly.add(ray, grip, hand);
      const state: HandState = {
        index,
        ray,
        grip,
        hand,
        laser,
        source: null,
        buttons: [],
        selecting: false,
        grabbing: false,
        grabWorld: new THREE.Vector3(),
        touch: new THREE.Vector3(),
        lastTouch: new THREE.Vector3(),
        hasTouch: false,
        inside: new Set(),
        lastStrumAt: 0,
        hoverParticle: -1,
        hoverPoint: new THREE.Vector3(),
        hoverLeave: false,
      };
      ray.addEventListener("connected", (event) => {
        state.source = (event as unknown as { data: XRInputSource }).data;
        laser.visible = !state.source.hand;
      });
      ray.addEventListener("disconnected", () => {
        state.source = null;
        state.inside.clear();
        state.hasTouch = false;
        laser.visible = false;
      });
      ray.addEventListener("selectstart", () => {
        state.selecting = true;
      });
      ray.addEventListener("selectend", () => {
        if (state.selecting && state.hoverLeave && this.host.leave) {
          this.pulse(state, 0.5, 60);
          this.host.leave.go();
        } else if (state.selecting && state.hoverParticle >= 0) {
          this.host.suggestDestination(state.hoverPoint.clone());
          this.pulse(state, 0.35, 40);
        }
        state.selecting = false;
      });
      ray.addEventListener("squeezestart", () => {
        state.grabbing = true;
        this.touchPoint(state, state.grabWorld);
      });
      ray.addEventListener("squeezeend", () => {
        state.grabbing = false;
      });
      this.hands.push(state);
    }

    this.reticle = new THREE.Mesh(
      new THREE.SphereGeometry(1, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xd8e8ff, transparent: true, opacity: 0.7, depthWrite: false }),
    );
    this.reticle.visible = false;
    scene.add(this.reticle);

    // When you float, you hang from your own line — like she would.
    this.dragline = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
      new THREE.LineBasicMaterial({
        color: 0xdfe9ff,
        transparent: true,
        opacity: 0.45,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.dragline.frustumCulled = false;
    this.dragline.visible = false;
    scene.add(this.dragline);

    // In VR, a giant needs somewhere to set the jar down.
    this.plinth = new THREE.Mesh(
      new THREE.CylinderGeometry(enclosure.radius * 1.35, enclosure.radius * 1.45, TABLE_HEIGHT * GIANT_SCALE, 64),
      new THREE.MeshStandardMaterial({ color: 0x1c1410, roughness: 0.7, metalness: 0.05 }),
    );
    this.plinth.position.set(enclosure.centerX, (-TABLE_HEIGHT * GIANT_SCALE) / 2 - 0.02, enclosure.centerZ);
    this.plinth.receiveShadow = true;
    this.plinth.visible = false;
    scene.add(this.plinth);

    this.panelCanvas = document.createElement("canvas");
    this.panelCanvas.width = 640;
    this.panelCanvas.height = 460;
    this.panelTexture = new THREE.CanvasTexture(this.panelCanvas);
    this.panelTexture.colorSpace = THREE.SRGBColorSpace;
    this.panel = new THREE.Mesh(
      new THREE.PlaneGeometry(0.16, 0.115),
      new THREE.MeshBasicMaterial({ map: this.panelTexture, transparent: true, depthWrite: false, toneMapped: false }),
    );
    // Above the left wrist, tilted toward the face.
    this.panel.position.set(0.0, 0.07, 0.03);
    this.panel.rotation.set(-0.9, 0, 0);
    this.panel.renderOrder = 10;
    this.hands[0].grip.add(this.panel);

    // A way back to wherever you came from: a tab under the wrist panel,
    // pointed at with the other hand.
    if (host.leave) {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 112;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "rgba(6, 7, 8, 0.86)";
        roundRect(ctx, 4, 4, canvas.width - 8, canvas.height - 8, 22);
        ctx.fill();
        ctx.strokeStyle = "rgba(233, 226, 212, 0.45)";
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = "#e9e2d4";
        ctx.font = "600 34px ui-sans-serif, system-ui, sans-serif";
        ctx.textBaseline = "middle";
        ctx.fillText(`\u2190  ${host.leave.label}`, 32, canvas.height / 2, canvas.width - 64);
      }
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      this.leaveTab = new THREE.Mesh(
        new THREE.PlaneGeometry(0.16, 0.028),
        new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false }),
      );
      this.leaveTab.position.set(0, -0.0735, 0.001);
      this.leaveTab.renderOrder = 10;
      this.panel.add(this.leaveTab);
    }

    // `?eye=1` brings both visitors early, for review.
    const soon = new URLSearchParams(location.search).get("eye") === "1";
    this.eye = new KeeperEye(scene, this.center, enclosure.radius, soon ? 6 : 70 + Math.random() * 50);
    this.eye.onArrive = (at) => {
      this.audio?.breath(at);
      this.host.eyeArrived();
    };
    this.wisp = new HandWisp(scene, soon ? 3 : 35 + Math.random() * 20);
    this.sparks = new JamSparks(scene);
    if (soon) (window as unknown as { __vesperXR: VesperXR }).__vesperXR = this;
  }

  get presenting(): boolean {
    return this.session !== null;
  }

  get currentMode(): XRMode | null {
    return this.mode;
  }

  /** The point the silk should face and how much thicker it should draw. */
  get eyePosition(): THREE.Vector3 {
    return this.head;
  }

  get silkWidthScale(): number {
    // Silk is drawn near a pixel wide from the desktop camera. Standing among
    // it, it needs a little more body, or it shimmers in and out per eye.
    return this.scale > 4 ? 2.6 : 1.7;
  }

  static async supported(): Promise<{ vr: boolean; ar: boolean }> {
    const xr = navigator.xr;
    if (!xr || !window.isSecureContext) return { vr: false, ar: false };
    const [vr, ar] = await Promise.all([
      xr.isSessionSupported("immersive-vr").catch(() => false),
      xr.isSessionSupported("immersive-ar").catch(() => false),
    ]);
    return { vr, ar };
  }

  async start(mode: XRMode): Promise<void> {
    if (this.session || !navigator.xr) return;
    this.audio ??= new XRAudio();
    this.audio.resume();
    const session = await navigator.xr.requestSession(mode === "ar" ? "immersive-ar" : "immersive-vr", {
      optionalFeatures: ["local-floor", "bounded-floor", "hand-tracking", "layers"],
    });
    this.session = session;
    this.mode = mode;
    this.framesInSession = 0;
    session.addEventListener("end", () => this.onEnd());

    const { camera } = this.host;
    this.savedCamera.position.copy(camera.position);
    this.savedCamera.quaternion.copy(camera.quaternion);
    this.dolly.add(camera);
    camera.position.set(0, 0, 0);
    camera.quaternion.identity();

    this.host.onSessionChange(true, mode);
    await this.host.renderer.xr.setSession(session);
  }

  stop(): void {
    void this.session?.end();
  }

  private onEnd(): void {
    const { camera, scene } = this.host;
    this.session = null;
    this.mode = null;
    this.transition = null;
    this.dolly.remove(camera);
    camera.position.copy(this.savedCamera.position);
    camera.quaternion.copy(this.savedCamera.quaternion);
    camera.scale.set(1, 1, 1);
    camera.updateMatrixWorld();
    scene.add(this.dolly);
    this.dolly.position.set(0, 0, 0);
    this.dolly.rotation.set(0, 0, 0);
    this.setScale(1);
    this.reticle.visible = false;
    this.dragline.visible = false;
    this.plinth.visible = false;
    for (const hand of this.hands) {
      hand.inside.clear();
      hand.hasTouch = false;
      hand.grabbing = false;
      hand.selecting = false;
    }
    this.host.endStrum();
    this.audio?.suspend();
    this.host.onSessionChange(false, null);
  }

  /**
   * Left stick click. Vestige comes with strobing light, so the first press
   * only warns on the wrist; a second press within a few seconds starts it.
   */
  toggleJam(): void {
    if (this.host.jam().active) {
      this.host.stopJam();
      this.jamConfirmUntil = 0;
    } else if (this.time < this.jamConfirmUntil) {
      this.jamConfirmUntil = 0;
      this.host.startJam();
    } else {
      this.jamConfirmUntil = this.time + 5;
    }
    this.panelTimer = 0;
  }

  /** A drum hit: felt in both hands, and thrown off the floor as sparks. */
  beat(strength: number): void {
    if (!this.session) return;
    if (strength >= 0.3) {
      for (const hand of this.hands) this.pulse(hand, Math.min(1, 0.2 + strength * 0.7), 30 + strength * 40);
    }
    if (strength >= 0.55) {
      const feet = this.v1.set(this.head.x, this.dolly.position.y, this.head.z);
      this.sparks.burst(feet, strength, this.scale);
    }
  }

  /** Her feet landing. Felt in your hands if you're near — or touching her silk. */
  footfall(at: THREE.Vector3): void {
    if (!this.session) return;
    const metres = at.distanceTo(this.head) / this.scale;
    const near = 1 / (1 + metres * metres * 0.35);
    this.audio?.footstep(at, near * 0.8);
    for (const hand of this.hands) {
      const touching = hand.inside.size > 0 || this.strumQuietFor < 0.4;
      const strength = touching ? Math.max(0.25, near) : near * 0.55;
      if (strength > 0.04) this.pulse(hand, Math.min(0.8, strength), 18);
    }
  }

  update(dt: number): void {
    if (!this.session) return;
    this.time += dt;
    this.framesInSession += 1;
    const { camera } = this.host;
    this.dolly.updateMatrixWorld(true);
    camera.getWorldPosition(this.head);
    this.headForward.set(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(this.q1));
    this.headUp.set(0, 1, 0).applyQuaternion(this.q1);

    // The pose only exists after the first rendered frame; place yourself then.
    if (this.framesInSession === 3) {
      if (this.mode === "ar") this.placeGiant(true);
      else this.placeTiny(true);
    }

    this.updateTransition(dt);
    this.pollButtons(dt);
    this.updateGrab();
    this.enforceBounds();
    this.dolly.updateMatrixWorld(true);
    camera.getWorldPosition(this.head);

    this.updatePointing();
    this.updateStrumming(dt);
    this.updateDragline();

    const tiny = this.scale < 4 && !this.transition;
    this.audio?.updateListener(this.head, this.headForward, this.headUp, 1 / this.scale);
    this.eye.update(dt, this.head, this.headForward, tiny && this.mode === "vr");
    const leftTouch = this.hands[0].hasTouch ? this.hands[0].touch : null;
    this.wisp.update(dt, leftTouch, this.v3.set(this.head.x, this.host.enclosure.height - 1, this.head.z), this.scale, tiny);

    const jam = this.host.jam();
    this.sparks.update(dt, this.head, this.scale, jam.mix);

    this.noticeIn -= dt;
    if (this.noticeIn <= 0 && tiny) {
      this.noticeIn = 22 + Math.random() * 26;
      if (this.host.spiderPosition(this.v1) && this.v1.distanceTo(this.head) < 9) {
        this.host.keeperNoticed(this.head.clone());
      }
    }

    this.panelTimer -= dt;
    if (this.panelTimer <= 0) {
      this.panelTimer = 0.5;
      this.drawPanel();
    }

    if (this.mode === "ar") this.host.renderer.setClearAlpha(0);
  }

  // --- Placement ---------------------------------------------------------------

  private headLocal(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.host.camera.position);
  }

  private headLocalYaw(): number {
    const forward = this.v2.set(0, 0, -1).applyQuaternion(this.host.camera.quaternion);
    return Math.atan2(-forward.x, -forward.z);
  }

  /** Dolly position that puts real-space point `local` at world point `world`. */
  private dollyFor(world: THREE.Vector3, local: THREE.Vector3, yaw: number, scale: number, out: THREE.Vector3): THREE.Vector3 {
    this.q1.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw);
    return out.copy(local).multiplyScalar(scale).applyQuaternion(this.q1).negate().add(world);
  }

  /** Bug-sized, standing on the substrate with the web overhead. */
  private placeTiny(instant: boolean): void {
    const { enclosure } = this.host;
    const spawnDirection = new THREE.Vector3(1, 0, 1.3).normalize();
    const spawn = this.center.clone().addScaledVector(spawnDirection, enclosure.radius * 0.6);
    spawn.y = this.host.floorAt(spawn.x, spawn.z);
    // Face into the jar, toward the tangle.
    const toward = this.v1.set(enclosure.centerX + 0.5 - spawn.x, 0, enclosure.centerZ - spawn.z);
    const worldYaw = Math.atan2(-toward.x, -toward.z);
    this.moveTo(spawn, worldYaw - this.headLocalYaw(), 1, instant);
  }

  /** Room-sized, the jar on a table in front of you. */
  private placeGiant(instant: boolean): void {
    const local = this.headLocal(this.v1).clone();
    const yaw = this.dolly.rotation.y;
    const forward = this.v2.set(0, 0, -1).applyQuaternion(this.host.camera.quaternion);
    forward.y = 0;
    forward.normalize();
    // The jar's base centre lands a little over half a metre ahead, at desk height.
    const desk = new THREE.Vector3(local.x + forward.x * 0.62, TABLE_HEIGHT, local.z + forward.z * 0.62);
    const target = this.dollyFor(this.center, desk, yaw, GIANT_SCALE, new THREE.Vector3());
    // Express it as "where your feet land" so the transition can share one path.
    const feetLocal = new THREE.Vector3(local.x, 0, local.z);
    const feetWorld = feetLocal.clone().multiplyScalar(GIANT_SCALE).applyQuaternion(this.q1.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw)).add(target);
    this.moveTo(feetWorld, yaw, GIANT_SCALE, instant);
  }

  /**
   * Put the point under your head at `feetWorld`, facing `yaw`, at `scale`.
   * Animated as one continuous shrink or growth so the room never jumps.
   */
  private moveTo(feetWorld: THREE.Vector3, yaw: number, scale: number, instant: boolean): void {
    const local = this.headLocal(this.v1);
    const anchor = new THREE.Vector3(local.x, 0, local.z);
    if (instant) {
      this.setScale(scale);
      this.dolly.rotation.y = yaw;
      this.dollyFor(feetWorld, anchor, yaw, scale, this.dolly.position);
      return;
    }
    const fromWorld = anchor.clone().multiplyScalar(this.scale).applyQuaternion(this.dolly.quaternion).add(this.dolly.position);
    this.transition = {
      elapsed: 0,
      duration: 2.2,
      fromScale: this.scale,
      toScale: scale,
      fromWorld,
      toWorld: feetWorld.clone(),
      anchor,
      fromYaw: this.dolly.rotation.y,
      toYaw: yaw,
    };
    this.audio?.whoosh(scale > this.scale);
  }

  private updateTransition(dt: number): void {
    const t = this.transition;
    if (!t) return;
    t.elapsed += dt;
    const u = Math.min(1, t.elapsed / t.duration);
    const eased = u * u * u * (u * (u * 6 - 15) + 10);
    const scale = Math.exp(THREE.MathUtils.lerp(Math.log(t.fromScale), Math.log(t.toScale), eased));
    let deltaYaw = t.toYaw - t.fromYaw;
    deltaYaw = Math.atan2(Math.sin(deltaYaw), Math.cos(deltaYaw));
    const yaw = t.fromYaw + deltaYaw * eased;
    // Travel through the jar in the space where the motion is perceived evenly:
    // a giant's step is long, a bug's short, so the path follows the scale.
    const world = this.v2.lerpVectors(t.fromWorld, t.toWorld, eased);
    // Lift over the glass while growing or shrinking so you never pass through it.
    world.y += Math.sin(Math.PI * eased) * this.host.enclosure.height * 1.4;
    this.setScale(scale);
    this.dolly.rotation.y = yaw;
    this.dollyFor(world, t.anchor, yaw, scale, this.dolly.position);
    if (u >= 1) this.transition = null;
  }

  private setScale(scale: number): void {
    this.scale = scale;
    this.dolly.scale.setScalar(scale);
    const giant = scale > 4;
    this.plinth.visible = giant && this.mode === "vr";
    this.panel.visible = this.session !== null;
  }

  toggleSize(): void {
    if (!this.session || this.transition) return;
    if (this.scale > 4) this.placeTiny(false);
    else this.placeGiant(false);
  }

  /** Right stick click: step through the air to somewhere you can see her face. */
  private goToHer(): void {
    if (this.scale > 4 || !this.host.spiderPosition(this.v1)) return;
    const her = this.v1.clone();
    const away = this.v2.set(this.head.x - her.x, 0, this.head.z - her.z);
    if (away.lengthSq() < 1e-4) away.set(1, 0, 0);
    away.normalize();
    const standAt = her.clone().addScaledVector(away, 2.4);
    // Keep the point inside the glass.
    const radial = this.v3.set(standAt.x - this.center.x, 0, standAt.z - this.center.z);
    const limit = this.host.enclosure.radius - 0.8;
    if (radial.length() > limit) {
      radial.setLength(limit);
      standAt.set(this.center.x + radial.x, standAt.y, this.center.z + radial.z);
    }
    const headHeight = this.host.camera.position.y;
    standAt.y = Math.max(this.host.floorAt(standAt.x, standAt.z), her.y - headHeight + 0.15);
    const facing = her.clone().sub(standAt);
    const worldYaw = Math.atan2(-facing.x, -facing.z);
    this.moveTo(standAt, worldYaw - this.headLocalYaw(), 1, true);
    this.pulse(this.hands[1], 0.3, 30);
  }

  // --- Input -------------------------------------------------------------------

  private pollButtons(dt: number): void {
    for (const state of this.hands) {
      const gamepad = state.source?.gamepad;
      if (!gamepad) continue;
      const pressed = gamepad.buttons.map((button) => button.pressed);
      const edge = (i: number) => pressed[i] === true && state.buttons[i] !== true;
      const right = state.source?.handedness === "right";
      const sx = gamepad.axes[2] ?? 0;
      const sy = gamepad.axes[3] ?? 0;

      if (right) {
        if (edge(4)) this.host.offerMoth(); // A
        if (edge(5)) this.host.callHer(); // B
        if (edge(3)) this.goToHer(); // stick click
        // Snap turn around your own head, and float on the vertical.
        if (Math.abs(sx) > 0.65 && this.snapArmed && !this.transition) {
          this.snapArmed = false;
          this.rotateAroundHead(-Math.sign(sx) * SNAP_TURN);
        } else if (Math.abs(sx) < 0.3) {
          this.snapArmed = true;
        }
        if (Math.abs(sy) > 0.15 && this.scale < 4 && !this.transition) {
          this.dolly.position.y -= sy * FLOAT_SPEED * dt;
        }
      } else {
        if (edge(4)) this.host.toggleLight(); // X
        if (edge(5)) this.toggleSize(); // Y
        if (edge(3)) this.toggleJam(); // stick click
        if ((Math.abs(sx) > 0.12 || Math.abs(sy) > 0.12) && !this.transition) {
          const forward = this.v1.copy(this.headForward);
          forward.y = 0;
          forward.normalize();
          const rightward = this.v2.crossVectors(forward, THREE.Object3D.DEFAULT_UP).normalize();
          const speed = MOVE_SPEED * this.scale * dt;
          this.dolly.position.addScaledVector(forward, -sy * speed).addScaledVector(rightward, sx * speed);
        }
      }
      state.buttons = pressed;
    }
  }

  private rotateAroundHead(angle: number): void {
    const head = this.head.clone();
    this.dolly.rotation.y += angle;
    this.dolly.updateMatrixWorld(true);
    const moved = this.host.camera.getWorldPosition(this.v1);
    this.dolly.position.x += head.x - moved.x;
    this.dolly.position.z += head.z - moved.z;
  }

  /** Squeeze and pull: the world moves with your hand. */
  private updateGrab(): void {
    if (this.transition) return;
    for (const state of this.hands) {
      if (!state.grabbing || !state.source) continue;
      this.dolly.updateMatrixWorld(true);
      const now = this.touchPoint(state, this.v1);
      this.dolly.position.add(this.v2.subVectors(state.grabWorld, now));
      break;
    }
  }

  private enforceBounds(): void {
    if (this.scale > 4 || this.transition || this.framesInSession < 4) return;
    const { enclosure, camera } = this.host;
    this.dolly.updateMatrixWorld(true);
    camera.getWorldPosition(this.head);
    const radial = this.v1.set(this.head.x - this.center.x, 0, this.head.z - this.center.z);
    const limit = enclosure.radius - 0.45;
    const distance = radial.length();
    if (distance > limit) {
      radial.multiplyScalar((distance - limit) / distance);
      this.dolly.position.sub(radial);
    }
    const floor = this.host.floorAt(this.head.x, this.head.z);
    const ceiling = enclosure.height - camera.position.y - 0.25;
    this.dolly.position.y = THREE.MathUtils.clamp(this.dolly.position.y, floor, Math.max(floor, ceiling));
  }

  private touchPoint(state: HandState, out: THREE.Vector3): THREE.Vector3 {
    const tip = state.source?.hand ? state.hand.joints["index-finger-tip"] : undefined;
    if (tip) return tip.getWorldPosition(out);
    // A controller's "finger" is just ahead of the ring.
    state.grip.getWorldPosition(out);
    const forward = this.v3.set(0, 0, -1).applyQuaternion(state.grip.getWorldQuaternion(this.q1));
    return out.addScaledVector(forward, 0.05 * this.scale);
  }

  // --- Pointing and strumming -----------------------------------------------------

  private updatePointing(): void {
    const store = this.host.particles;
    const positions = store.positions;
    let shown = false;
    for (const state of this.hands) {
      state.hoverParticle = -1;
      state.hoverLeave = false;
      if (!state.source || state.source.hand && !state.selecting) {
        state.laser.visible = false;
        continue;
      }
      const origin = state.ray.getWorldPosition(this.v1);
      const direction = this.v2.set(0, 0, -1).applyQuaternion(state.ray.getWorldQuaternion(this.q1));
      // The way-back tab sits on the left wrist; only the other hand can point at it.
      if (this.leaveTab && this.leaveTab.visible && state.index !== 0) {
        this.leaveRay.set(origin, direction);
        const hit = this.leaveRay.intersectObject(this.leaveTab, false)[0];
        if (hit) {
          state.hoverLeave = true;
          state.laser.visible = true;
          state.laser.scale.set(1, 1, hit.distance / this.scale);
          (state.laser.material as THREE.LineBasicMaterial).opacity = 0.9;
          continue;
        }
      }
      let bestAngle = POINT_TOLERANCE;
      let bestDistance = 0;
      for (let i = 0; i < store.count; i += 1) {
        const dx = positions[i * 3] - origin.x;
        const dy = positions[i * 3 + 1] - origin.y;
        const dz = positions[i * 3 + 2] - origin.z;
        const along = dx * direction.x + dy * direction.y + dz * direction.z;
        if (along <= 0.2 * this.scale) continue;
        const length = Math.hypot(dx, dy, dz);
        const angle = Math.acos(Math.min(1, along / length));
        // Slight preference for nearer silk when two strands line up.
        const score = angle + length * 0.0004 / this.scale;
        if (score < bestAngle) {
          bestAngle = score;
          bestDistance = along;
          state.hoverParticle = i;
        }
      }
      state.laser.visible = true;
      if (state.hoverParticle >= 0) {
        const i = state.hoverParticle;
        state.hoverPoint.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
        state.laser.scale.set(1, 1, bestDistance / this.scale);
        (state.laser.material as THREE.LineBasicMaterial).opacity = 0.7;
        if (!shown) {
          this.reticle.position.copy(state.hoverPoint);
          this.reticle.scale.setScalar(0.03 * Math.max(1, bestDistance * 0.08) * Math.sqrt(this.scale));
          shown = true;
        }
      } else {
        state.laser.scale.set(1, 1, 6);
        (state.laser.material as THREE.LineBasicMaterial).opacity = 0.22;
      }
    }
    this.reticle.visible = shown;
  }

  private updateStrumming(dt: number): void {
    const positions = this.host.particles.positions;
    const radius = TOUCH_RADIUS * this.scale;
    let anyInside = false;
    for (const state of this.hands) {
      if (!state.source) {
        state.hasTouch = false;
        continue;
      }
      const current = this.touchPoint(state, state.touch);
      if (!state.hasTouch) state.lastTouch.copy(current);
      state.hasTouch = true;
      const motion = this.v1.subVectors(current, state.lastTouch);
      const speed = motion.length() / Math.max(dt, 1e-4) / this.scale; // m/s at your scale

      // Coarse cull: a strand is only worth testing when your hand is near its
      // bounding sphere — cheap enough to run for every strand every frame.
      const strands = this.host.strands;
      for (let s = 0; s < strands.length; s += 1) {
        const indices = strands[s].particleIndices;
        let closest = Infinity;
        let closestParticle = -1;
        for (let k = 0; k < indices.length - 1; k += 1) {
          const a = indices[k] * 3;
          const b = indices[k + 1] * 3;
          const d = segmentDistance(
            state.lastTouch, current,
            positions[a], positions[a + 1], positions[a + 2],
            positions[b], positions[b + 1], positions[b + 2],
          );
          if (d < closest) {
            closest = d;
            closestParticle = indices[k];
          }
        }
        const wasInside = state.inside.has(s);
        if (closest <= radius) {
          anyInside = true;
          if (!wasInside) {
            state.inside.add(s);
            // The moment of crossing: a note, a buzz, and a tug on the silk.
            if (this.time - state.lastStrumAt > 0.05) {
              state.lastStrumAt = this.time;
              const direction = speed > 0.02 ? motion.clone().normalize() : this.headForward.clone();
              const strength = THREE.MathUtils.clamp(speed * 0.55, 0.12, 0.8);
              this.host.strum(closestParticle, current.clone(), direction, strength);
              this.audio?.harp(current, this.strandLength01[s] ?? 0.5, Math.min(1, speed));
              this.pulse(state, 0.25 + strength * 0.5, 22);
            }
          }
        } else if (wasInside && closest > radius * 1.6) {
          state.inside.delete(s);
        }
      }
      state.lastTouch.copy(current);
    }
    if (anyInside) {
      this.strumQuietFor = 0;
    } else {
      const before = this.strumQuietFor;
      this.strumQuietFor += dt;
      if (before < 0.7 && this.strumQuietFor >= 0.7) this.host.endStrum();
    }
  }

  private updateDragline(): void {
    if (this.scale > 4 || this.transition) {
      this.dragline.visible = false;
      return;
    }
    const floor = this.host.floorAt(this.head.x, this.head.z);
    const lifted = this.dolly.position.y - floor;
    this.dragline.visible = lifted > 0.25;
    if (!this.dragline.visible) return;
    const attribute = this.dragline.geometry.getAttribute("position") as THREE.BufferAttribute;
    // From just behind your waist up to the lid.
    const back = this.v1.copy(this.headForward).setY(0).normalize().multiplyScalar(-0.12);
    attribute.setXYZ(0, this.head.x + back.x, this.head.y - 0.55, this.head.z + back.z);
    attribute.setXYZ(1, this.head.x + back.x * 4, this.host.enclosure.height - 0.05, this.head.z + back.z * 4);
    attribute.needsUpdate = true;
  }

  private pulse(state: HandState, intensity: number, ms: number): void {
    const actuator = state.source?.gamepad?.hapticActuators?.[0] as
      | { pulse?: (value: number, duration: number) => Promise<boolean> }
      | undefined;
    try {
      void actuator?.pulse?.(intensity, ms)?.catch?.(() => undefined);
    } catch {
      // Hands and some runtimes have no actuator; silence is fine.
    }
  }

  private drawPanel(): void {
    const ctx = this.panelCanvas.getContext("2d");
    if (!ctx) return;
    const { name, state, activity } = this.host.status();
    const w = this.panelCanvas.width;
    const h = this.panelCanvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "rgba(6, 7, 8, 0.82)";
    roundRect(ctx, 4, 4, w - 8, h - 8, 26);
    ctx.fill();
    ctx.strokeStyle = "rgba(190, 210, 235, 0.25)";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = "#e9e2d4";
    ctx.font = "600 44px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(name.toUpperCase(), 30, 64);
    ctx.fillStyle = "#d35a4a";
    ctx.font = "600 24px ui-monospace, monospace";
    ctx.fillText(state.toUpperCase(), 30, 100);
    ctx.fillStyle = "#a9a49a";
    ctx.font = "italic 26px ui-serif, Georgia, serif";
    ctx.fillText(activity, 30, 136);

    const jam = this.host.jam();
    if (jam.active || this.time < this.jamConfirmUntil) {
      ctx.fillStyle = "rgba(152, 43, 255, 0.28)";
      roundRect(ctx, 18, 156, w - 36, 52, 14);
      ctx.fill();
      ctx.fillStyle = "#f0d8ff";
      ctx.font = "600 24px ui-monospace, monospace";
      ctx.fillText(
        jam.active
          ? `VESTIGE  ${jam.time}  · L click stops`
          : "Flashing lights! L click again to jam",
        34, 191, w - 68,
      );
      this.panelTexture.needsUpdate = true;
      return;
    }
    const lines = [
      "L stick walk · R stick turn / float",
      "trigger  point at silk: she may go",
      "touch silk to strum · grip to pull",
      "A moth · B call her · X red lamp",
      "R click go to her · L click jam",
      this.scale > 4 ? "Y  shrink into the jar" : "Y  grow back to keeper size",
    ];
    ctx.fillStyle = "#c9d6e6";
    ctx.font = "24px ui-monospace, monospace";
    lines.forEach((line, i) => ctx.fillText(line, 30, 196 + i * 42, w - 60));
    this.panelTexture.needsUpdate = true;
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Closest distance between segment PQ (a hand's path this frame) and AB (a piece of silk). */
function segmentDistance(
  p: THREE.Vector3,
  q: THREE.Vector3,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): number {
  const d1x = q.x - p.x, d1y = q.y - p.y, d1z = q.z - p.z;
  const d2x = bx - ax, d2y = by - ay, d2z = bz - az;
  const rx = p.x - ax, ry = p.y - ay, rz = p.z - az;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0;
  let t = 0;
  if (a <= 1e-10 && e <= 1e-10) {
    return Math.hypot(rx, ry, rz);
  }
  if (a <= 1e-10) {
    t = THREE.MathUtils.clamp(f / e, 0, 1);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-10) {
      s = THREE.MathUtils.clamp(-c / a, 0, 1);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom > 1e-10 ? THREE.MathUtils.clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = THREE.MathUtils.clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = THREE.MathUtils.clamp((b - c) / a, 0, 1);
      }
    }
  }
  const cx = p.x + d1x * s - (ax + d2x * t);
  const cy = p.y + d1y * s - (ay + d2y * t);
  const cz = p.z + d1z * s - (az + d2z * t);
  return Math.hypot(cx, cy, cz);
}
