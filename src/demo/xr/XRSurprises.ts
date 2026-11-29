import * as THREE from "three";

// --- Shared painting ----------------------------------------------------------

function glowTexture(inner: string, outer: string): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, inner);
  gradient.addColorStop(0.25, outer);
  gradient.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function paintSclera(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#e9e1d6";
  ctx.fillRect(0, 0, 1024, 512);
  // Wet, slightly bloodshot: the eye of somebody who has been staring into a
  // jar far too late at night.
  ctx.lineCap = "round";
  for (let i = 0; i < 70; i += 1) {
    let x = Math.random() * 1024;
    let y = Math.random() < 0.5 ? 40 + Math.random() * 120 : 352 + Math.random() * 120;
    ctx.strokeStyle = `rgba(${150 + Math.random() * 60}, ${30 + Math.random() * 30}, 40, ${0.15 + Math.random() * 0.35})`;
    ctx.lineWidth = 0.6 + Math.random() * 1.8;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let s = 0; s < 6; s += 1) {
      x += (Math.random() - 0.5) * 60;
      y += (y < 256 ? 1 : -1) * Math.random() * 28;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function paintIris(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const c = size / 2;
  const base = ctx.createRadialGradient(c, c, 40, c, c, c);
  base.addColorStop(0, "#c9a24a");
  base.addColorStop(0.35, "#6f7f3c");
  base.addColorStop(0.8, "#3b5a52");
  base.addColorStop(0.97, "#1a2422");
  base.addColorStop(1, "rgba(10,14,14,0)");
  ctx.fillStyle = base;
  ctx.beginPath();
  ctx.arc(c, c, c, 0, Math.PI * 2);
  ctx.fill();
  // Radial fibres.
  for (let i = 0; i < 520; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const r0 = 60 + Math.random() * 40;
    const r1 = 150 + Math.random() * 100;
    ctx.strokeStyle = `rgba(${200 + Math.random() * 55}, ${190 + Math.random() * 50}, ${120 + Math.random() * 80}, ${0.05 + Math.random() * 0.14})`;
    ctx.lineWidth = 1 + Math.random() * 2;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(angle) * r0, c + Math.sin(angle) * r0);
    ctx.lineTo(c + Math.cos(angle + (Math.random() - 0.5) * 0.08) * r1, c + Math.sin(angle) * r1);
    ctx.stroke();
  }
  // Pupil.
  const pupil = ctx.createRadialGradient(c, c, 0, c, c, 78);
  pupil.addColorStop(0, "#020202");
  pupil.addColorStop(0.85, "#050505");
  pupil.addColorStop(1, "rgba(5,5,5,0)");
  ctx.fillStyle = pupil;
  ctx.beginPath();
  ctx.arc(c, c, 80, 0, Math.PI * 2);
  ctx.fill();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// --- The keeper's eye --------------------------------------------------------

/** A human eye at the scale you've been shrunk to — and then some. */
const EYE_RADIUS = 1.6;

/**
 * You came in here to watch her. Every so often, something on the other side
 * of the glass comes to watch you.
 *
 * Very rare, very slow. It drifts up to the outside of the jar somewhere just
 * off the edge of your vision, follows your head with small saccades, blinks,
 * breathes once, and leaves.
 */
export class KeeperEye {
  readonly group = new THREE.Group();
  private readonly eyeball = new THREE.Group();
  private readonly materials: THREE.Material[] = [];
  private readonly halo: THREE.Sprite;
  private phase: "away" | "arriving" | "watching" | "leaving" = "away";
  private timer = 0;
  private nextVisitIn: number;
  private nextBlinkIn = 2;
  private blink = 0;
  private readonly gaze = new THREE.Vector3();
  private readonly gazeJitter = new THREE.Vector3();
  private nextSaccadeIn = 0;
  private opacity = 0;
  /** Fires once each time it settles in to look at you. */
  onArrive: ((at: THREE.Vector3) => void) | null = null;

  constructor(
    scene: THREE.Scene,
    private readonly center: THREE.Vector3,
    private readonly radius: number,
    firstVisitSeconds: number,
  ) {
    this.nextVisitIn = firstVisitSeconds;
    const R = EYE_RADIUS;
    const sclera = new THREE.MeshStandardMaterial({
      map: paintSclera(),
      roughness: 0.18,
      metalness: 0,
      emissive: new THREE.Color(0.42, 0.37, 0.33),
      transparent: true,
    });
    const iris = new THREE.MeshStandardMaterial({
      map: paintIris(),
      roughness: 0.12,
      transparent: true,
      emissive: new THREE.Color(0.32, 0.3, 0.2),
      depthWrite: false,
    });
    const ball = new THREE.Mesh(new THREE.SphereGeometry(R, 48, 32), sclera);
    // A shallow bulged cap for the iris rather than a flat disc, so it sits on
    // the surface from every angle you're likely to see it from.
    const irisCap = new THREE.Mesh(
      new THREE.SphereGeometry(R * 1.008, 48, 16, 0, Math.PI * 2, 0, 0.5),
      iris,
    );
    irisCap.rotation.x = Math.PI / 2;
    // Spherical cap UVs run around the pole; remap them to a flat projection so
    // the painted iris lands concentric.
    const uv = irisCap.geometry.getAttribute("uv") as THREE.BufferAttribute;
    const pos = irisCap.geometry.getAttribute("position") as THREE.BufferAttribute;
    const capRadius = R * 1.008 * Math.sin(0.5);
    for (let i = 0; i < uv.count; i += 1) {
      uv.setXY(i, 0.5 + pos.getX(i) / capRadius / 2, 0.5 - pos.getZ(i) / capRadius / 2);
    }
    uv.needsUpdate = true;
    const glint = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTexture("rgba(255,255,255,1)", "rgba(255,255,255,0.25)"),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    glint.scale.setScalar(R * 0.35);
    glint.position.set(R * 0.28, R * 0.3, R * 1.02);
    this.eyeball.add(ball, irisCap, glint);

    this.halo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTexture("rgba(150,98,78,0.85)", "rgba(96,58,44,0.6)"),
        transparent: true,
        depthWrite: false,
      }),
    );
    this.halo.scale.setScalar(R * 5);
    this.group.add(this.halo, this.eyeball);
    this.materials.push(sclera, iris, glint.material, this.halo.material);
    this.group.visible = false;
    scene.add(this.group);
  }

  get worldPosition(): THREE.Vector3 {
    return this.group.position;
  }

  get visible(): boolean {
    return this.phase !== "away";
  }

  update(dt: number, head: THREE.Vector3, headForward: THREE.Vector3, enabled: boolean): void {
    if (this.phase === "away") {
      if (!enabled) return;
      this.nextVisitIn -= dt;
      if (this.nextVisitIn > 0) return;
      this.arrive(head, headForward);
    }
    this.timer += dt;

    if (this.phase === "arriving") {
      this.opacity = Math.min(1, this.timer / 4);
      if (this.timer >= 4) {
        this.phase = "watching";
        this.timer = 0;
        this.onArrive?.(this.group.position);
      }
    } else if (this.phase === "watching") {
      if (this.timer > 14 || !enabled) {
        this.phase = "leaving";
        this.timer = 0;
      }
    } else if (this.phase === "leaving") {
      this.opacity = Math.max(0, 1 - this.timer / 3.5);
      if (this.timer >= 3.5) {
        this.phase = "away";
        this.group.visible = false;
        this.nextVisitIn = 200 + Math.random() * 260;
        return;
      }
    }

    // Saccades: it never looks *exactly* at you for long.
    this.nextSaccadeIn -= dt;
    if (this.nextSaccadeIn <= 0) {
      this.nextSaccadeIn = 0.5 + Math.random() * 1.6;
      this.gazeJitter.set((Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 0.3, (Math.random() - 0.5) * 0.5);
    }
    this.gaze.lerp(head.clone().add(this.gazeJitter), 1 - Math.exp(-dt * 14));
    this.eyeball.lookAt(this.gaze);

    this.nextBlinkIn -= dt;
    if (this.nextBlinkIn <= 0) {
      this.blink = 1;
      this.nextBlinkIn = 2.5 + Math.random() * 4;
    }
    this.blink = Math.max(0, this.blink - dt * 5.5);
    const lid = 1 - Math.sin(this.blink * Math.PI) * 0.94;
    this.eyeball.scale.set(1, lid, 1);

    for (const material of this.materials) material.opacity = this.opacity;
  }

  private arrive(head: THREE.Vector3, headForward: THREE.Vector3): void {
    // Over your shoulder, on the nearest stretch of glass in that direction:
    // you'll feel it before you see it.
    const yaw = Math.atan2(headForward.x, headForward.z) + (Math.random() < 0.5 ? -1 : 1) * (1.75 + Math.random() * 0.6);
    const dx = Math.sin(yaw);
    const dz = Math.cos(yaw);
    const px = head.x - this.center.x;
    const pz = head.z - this.center.z;
    const along = px * dx + pz * dz;
    const reach = Math.sqrt(Math.max(0, along * along - (px * px + pz * pz - this.radius * this.radius)));
    const t = -along + reach;
    const wallX = px + dx * t;
    const wallZ = pz + dz * t;
    const outward = (this.radius + EYE_RADIUS * 0.9 + 0.35) / this.radius;
    this.group.position.set(
      this.center.x + wallX * outward,
      THREE.MathUtils.clamp(head.y + 0.4 + Math.random() * 1.2, 1.6, 12),
      this.center.z + wallZ * outward,
    );
    this.gaze.copy(head);
    this.phase = "arriving";
    this.timer = 0;
    this.opacity = 0;
    this.group.visible = true;
  }
}

// --- A firefly that likes you -------------------------------------------------

/**
 * Her firefly visits the room. This one visits *you*: it drifts down from the
 * lid, finds your left hand, and keeps circling it, settling when you hold it
 * still and bolting in a loose orbit when you move.
 */
export class HandWisp {
  private readonly sprite: THREE.Sprite;
  private readonly position = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly lastHand = new THREE.Vector3();
  private stillness = 0;
  private arrivedAt = -1;
  private time = 0;
  private waitFor: number;
  active = false;

  constructor(scene: THREE.Scene, firstVisitSeconds: number) {
    this.waitFor = firstVisitSeconds;
    this.sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTexture("rgba(240,255,170,1)", "rgba(190,230,90,0.45)"),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.sprite.visible = false;
    scene.add(this.sprite);
  }

  update(dt: number, hand: THREE.Vector3 | null, spawn: THREE.Vector3, unit: number, enabled: boolean): void {
    this.time += dt;
    if (!this.active) {
      if (!enabled || !hand) return;
      this.waitFor -= dt;
      if (this.waitFor > 0) return;
      this.active = true;
      this.position.copy(spawn);
      this.velocity.set(0, 0, 0);
      this.lastHand.copy(hand);
      this.sprite.visible = true;
    }
    if (!enabled) {
      this.active = false;
      this.sprite.visible = false;
      this.waitFor = 20;
      return;
    }

    if (hand) {
      const handSpeed = hand.distanceTo(this.lastHand) / Math.max(dt, 1e-4) / unit;
      this.lastHand.copy(hand);
      this.stillness = handSpeed < 0.08 ? Math.min(1, this.stillness + dt * 0.5) : Math.max(0, this.stillness - dt * 3);
      const orbit = THREE.MathUtils.lerp(0.22, 0.05, this.stillness) * unit;
      const angle = this.time * THREE.MathUtils.lerp(2.4, 0.6, this.stillness);
      this.target.set(
        hand.x + Math.cos(angle) * orbit,
        hand.y + (0.07 + Math.sin(this.time * 1.7) * 0.03) * unit,
        hand.z + Math.sin(angle) * orbit,
      );
      if (this.arrivedAt < 0 && this.position.distanceTo(hand) < 0.3 * unit) this.arrivedAt = this.time;
    }

    // Spring toward the target with a little wander — a bug, not a cursor.
    const k = 6;
    this.velocity.addScaledVector(this.target.clone().sub(this.position), k * dt);
    this.velocity.multiplyScalar(Math.exp(-dt * 2.8));
    this.velocity.x += (Math.random() - 0.5) * dt * 0.8 * unit;
    this.velocity.y += (Math.random() - 0.5) * dt * 0.8 * unit;
    this.velocity.z += (Math.random() - 0.5) * dt * 0.8 * unit;
    const maxSpeed = 2.2 * unit;
    if (this.velocity.length() > maxSpeed) this.velocity.setLength(maxSpeed);
    this.position.addScaledVector(this.velocity, dt);
    this.sprite.position.copy(this.position);

    // Slow, deliberate pulses with dark gaps. Brighter when it trusts you.
    const pulse = Math.max(0, Math.sin(this.time * 2.1)) ** 3;
    const glow = 0.18 + pulse * (0.65 + this.stillness * 0.35);
    (this.sprite.material as THREE.SpriteMaterial).opacity = glow;
    this.sprite.scale.setScalar((0.07 + pulse * 0.07) * unit);
  }
}

// --- Storm sparks --------------------------------------------------------------

/**
 * Inside the jar during Vestige, the drums don't just flash the room: every
 * hard hit throws a ring of violet sparks off the substrate around you, and
 * a slow drift of embers rises through the silk for as long as the song runs.
 */
export class JamSparks {
  private static readonly COUNT = 640;
  private readonly points: THREE.Points;
  private readonly positions: Float32Array;
  private readonly velocities: Float32Array;
  private readonly life: Float32Array;
  private readonly colors: Float32Array;
  private cursor = 0;
  private driftDebt = 0;
  private readonly hot = new THREE.Color(0xf2c6ff);
  private readonly cool = new THREE.Color(0x7a2cff);

  constructor(scene: THREE.Scene) {
    const n = JamSparks.COUNT;
    this.positions = new Float32Array(n * 3);
    this.velocities = new Float32Array(n * 3);
    this.life = new Float32Array(n);
    this.colors = new Float32Array(n * 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("color", new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(
      geometry,
      new THREE.PointsMaterial({
        size: 0.075,
        map: sparkTexture(),
        vertexColors: true,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.points.frustumCulled = false;
    this.points.visible = false;
    scene.add(this.points);
  }

  /** A ring thrown off the floor around `feet`, scaled by the hit. */
  burst(feet: THREE.Vector3, strength: number, unit: number): void {
    const count = Math.round(14 + strength * 34);
    const ring = (0.6 + Math.random() * 0.5) * unit;
    const phase = Math.random() * Math.PI * 2;
    for (let i = 0; i < count; i += 1) {
      const angle = phase + (i / count) * Math.PI * 2;
      const speed = (0.9 + strength * 1.8) * unit;
      this.spawn(
        feet.x + Math.cos(angle) * ring,
        feet.y + 0.04 * unit,
        feet.z + Math.sin(angle) * ring,
        Math.cos(angle) * speed * 0.8,
        (0.9 + Math.random() * 1.6) * unit * (0.5 + strength),
        Math.sin(angle) * speed * 0.8,
        1.4 + Math.random() * 0.9,
      );
    }
  }

  update(dt: number, head: THREE.Vector3, unit: number, mix: number): void {
    // Embers drift up around you for the whole song, thinning as it fades.
    this.driftDebt += dt * 26 * mix;
    while (this.driftDebt >= 1) {
      this.driftDebt -= 1;
      const angle = Math.random() * Math.PI * 2;
      const radius = (0.5 + Math.random() * 4.5) * unit;
      this.spawn(
        head.x + Math.cos(angle) * radius,
        head.y - (1.6 - Math.random() * 0.6) * unit,
        head.z + Math.sin(angle) * radius,
        (Math.random() - 0.5) * 0.15 * unit,
        (0.25 + Math.random() * 0.45) * unit,
        (Math.random() - 0.5) * 0.15 * unit,
        3 + Math.random() * 3,
      );
    }

    let alive = false;
    const p = this.positions;
    const v = this.velocities;
    const drag = Math.exp(-dt * 1.4);
    for (let i = 0; i < JamSparks.COUNT; i += 1) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const k = i * 3;
      if (this.life[i] <= 0) {
        this.colors[k] = this.colors[k + 1] = this.colors[k + 2] = 0;
        continue;
      }
      alive = true;
      v[k] *= drag;
      v[k + 1] = v[k + 1] * drag - 0.35 * unit * dt;
      v[k + 2] *= drag;
      p[k] += v[k] * dt;
      p[k + 1] += v[k + 1] * dt;
      p[k + 2] += v[k + 2] * dt;
      // Hot white-violet when fresh, cooling to deep violet as it dies.
      const heat = Math.min(1, this.life[i] / 1.2);
      const fade = Math.min(1, this.life[i] * 1.5);
      this.colors[k] = THREE.MathUtils.lerp(this.cool.r, this.hot.r, heat) * fade;
      this.colors[k + 1] = THREE.MathUtils.lerp(this.cool.g, this.hot.g, heat) * fade;
      this.colors[k + 2] = THREE.MathUtils.lerp(this.cool.b, this.hot.b, heat) * fade;
    }
    this.points.visible = alive;
    if (!alive) return;
    (this.points.material as THREE.PointsMaterial).size = 0.075 * unit;
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.color.needsUpdate = true;
  }

  private spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % JamSparks.COUNT;
    const k = i * 3;
    this.positions[k] = x;
    this.positions[k + 1] = y;
    this.positions[k + 2] = z;
    this.velocities[k] = vx;
    this.velocities[k + 1] = vy;
    this.velocities[k + 2] = vz;
    this.life[i] = life;
  }
}

function sparkTexture(): THREE.CanvasTexture {
  return glowTexture("rgba(255,255,255,1)", "rgba(255,255,255,0.35)");
}
