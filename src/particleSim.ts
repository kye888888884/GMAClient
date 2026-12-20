export const PARTICLE_FIXED_STEP_MS = 1000 / 60;

export type ParticleEmitter = {
  name?: string;
  enabled?: boolean;
  locked?: boolean;
  mode?: number;
  shape?: number;
  distribution?: number;
  emitCount?: number;
  emitDelayMin?: number;
  emitDelayMax?: number;
  emitDelayUnits?: number;
  emitIntervalMin?: number;
  emitIntervalMax?: number;
  emitIntervalUnits?: number;
  headPosition?: number;
  regionX?: number;
  regionY?: number;
  regionW?: number;
  regionH?: number;
  lifetimeMin?: number;
  lifetimeMax?: number;
  speedMin?: number;
  speedMax?: number;
  speedIncrease?: number;
  speedWiggle?: number;
  directionMin?: number;
  directionMax?: number;
  directionIncrease?: number;
  directionWiggle?: number;
  gravityForce?: number;
  gravityDirection?: number;
  sizeMin?: number;
  sizeMax?: number;
  sizeIncrease?: number;
  sizeWiggle?: number;
  scaleX?: number;
  scaleY?: number;
  orientationMin?: number;
  orientationMax?: number;
  orientationIncrease?: number;
  orientationWiggle?: number;
  orientationRelative?: boolean;
  startColour?: number;
  midColour?: number;
  endColour?: number;
  additiveBlend?: boolean;
  texture?: number;
  spriteId?: { name?: string; path?: string } | null;
  spriteAnimate?: boolean;
  spriteRandom?: boolean;
  spriteStretch?: boolean;
};

export type ParticleSystem = {
  xorigin?: number;
  yorigin?: number;
  drawOrder?: number;
  emitters?: ParticleEmitter[];
};

export type SimParticle = {
  emitterIndex: number;
  x: number;
  y: number;
  speed: number;
  angle: number;
  vx: number;
  vy: number;
  size: number;
  sizeIncrease: number;
  scaleX: number;
  scaleY: number;
  orientation: number;
  orientationIncrease: number;
  orientationRelative: boolean;
  lifetimeSteps: number;
  ageSteps: number;
  startColour: number;
  midColour: number;
  endColour: number;
  additiveBlend: boolean;
  texture: number;
  spriteName: string | null;
  spriteFrame: number;
  seed: number;
};

const textureCache = new Map<number, HTMLCanvasElement>();
const particleImageCache = new Map<number, HTMLImageElement>();

if (typeof document !== "undefined") {
  for (let index = 0; index <= 13; index += 1) {
    const image = new Image();
    image.decoding = "async";
    image.src = `/particle_shapes/${index}.png`;
    particleImageCache.set(index, image);
  }
}

function finite(value: unknown, fallback: number) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function randomRange(min: number, max: number) {
  if (max <= min) return min;
  return min + Math.random() * (max - min);
}

function randomWiggle(value: number, wiggle: number) {
  return value + randomRange(-wiggle, wiggle);
}

function gaussianRandom() {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function sampleDistribution(distribution: number) {
  if (distribution === 1) return Math.max(-1, Math.min(1, gaussianRandom() * 0.35));
  if (distribution === 2) return Math.max(-1, Math.min(1, 1 - Math.abs(gaussianRandom()) * 0.35));
  return Math.random() * 2 - 1;
}

function spawnOffset(emitter: ParticleEmitter) {
  const shape = finite(emitter.shape, 0);
  const distribution = finite(emitter.distribution, 0);
  let x = 0;
  let y = 0;

  if (shape === 1) {
    const angle = Math.random() * Math.PI * 2;
    const radius = Math.sqrt(Math.random());
    x = Math.cos(angle) * radius;
    y = Math.sin(angle) * radius;
  } else if (shape === 2) {
    do {
      x = Math.random() * 2 - 1;
      y = Math.random() * 2 - 1;
    } while (Math.abs(x) + Math.abs(y) > 1);
  } else if (shape === 3) {
    x = sampleDistribution(distribution);
    y = 0;
  } else {
    x = sampleDistribution(distribution);
    y = sampleDistribution(distribution);
  }

  const width = finite(emitter.regionW, 64);
  const height = finite(emitter.regionH, 64);
  return {
    x: finite(emitter.regionX, 0) + x * width * 0.5,
    y: finite(emitter.regionY, 0) + y * height * 0.5
  };
}

function unitSeconds(value: number, units: number) {
  return units === 1 ? value / 60 : value;
}

export function createBuiltinTextureCanvas(texture: number) {
  const normalized = Math.max(0, Math.min(13, Math.round(finite(texture, 7))));
  const cached = textureCache.get(normalized);
  if (cached) return cached;

  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, 64, 64);
    ctx.save();
    ctx.translate(32, 32);

    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    switch (normalized) {
      case 0:
        ctx.fillRect(-2, -2, 4, 4);
        break;
      case 1:
        ctx.beginPath(); ctx.arc(0, 0, 24, 0, Math.PI * 2); ctx.fill();
        break;
      case 2:
        ctx.fillRect(-24, -24, 48, 48);
        break;
      case 3:
        {
          const gradient = ctx.createLinearGradient(-28, 0, 28, 0);
          gradient.addColorStop(0, "rgba(255,255,255,0)");
          gradient.addColorStop(0.15, "rgba(255,255,255,0.35)");
          gradient.addColorStop(0.5, "rgba(255,255,255,1)");
          gradient.addColorStop(0.85, "rgba(255,255,255,0.35)");
          gradient.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = gradient;
          ctx.fillRect(-28, -3, 56, 6);
        }
        break;
      case 4:
        ctx.beginPath();
        for (let index = 0; index < 10; index += 1) {
          const angle = -Math.PI / 2 + index * Math.PI / 5;
          const radius = index % 2 === 0 ? 28 : 12;
          const x = Math.cos(angle) * radius;
          const y = Math.sin(angle) * radius;
          if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath(); ctx.fill();
        break;
      case 5:
        ctx.beginPath(); ctx.arc(0, 0, 22, 0, Math.PI * 2); ctx.lineWidth = 4; ctx.stroke();
        break;
      case 6:
        {
          const gradient = ctx.createRadialGradient(0, 0, 16, 0, 0, 28);
          gradient.addColorStop(0, "rgba(255,255,255,0)");
          gradient.addColorStop(0.58, "rgba(255,255,255,0)");
          gradient.addColorStop(0.72, "rgba(255,255,255,1)");
          gradient.addColorStop(0.86, "rgba(255,255,255,0.55)");
          gradient.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = gradient;
          ctx.beginPath(); ctx.arc(0, 0, 28, 0, Math.PI * 2); ctx.fill();
        }
        break;
      case 7:
        {
          const gradient = ctx.createRadialGradient(-7, -7, 1, 0, 0, 28);
          gradient.addColorStop(0, "rgba(255,255,255,1)");
          gradient.addColorStop(0.22, "rgba(255,255,255,0.96)");
          gradient.addColorStop(0.65, "rgba(255,255,255,0.55)");
          gradient.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = gradient;
          ctx.beginPath(); ctx.arc(0, 0, 28, 0, Math.PI * 2); ctx.fill();
        }
        break;
      case 8:
        {
          const horizontal = ctx.createLinearGradient(-30, 0, 30, 0);
          horizontal.addColorStop(0, "rgba(255,255,255,0)");
          horizontal.addColorStop(0.35, "rgba(255,255,255,0.18)");
          horizontal.addColorStop(0.5, "rgba(255,255,255,0.95)");
          horizontal.addColorStop(0.65, "rgba(255,255,255,0.18)");
          horizontal.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = horizontal;
          ctx.fillRect(-30, -2.5, 60, 5);
          const vertical = ctx.createLinearGradient(0, -30, 0, 30);
          vertical.addColorStop(0, "rgba(255,255,255,0)");
          vertical.addColorStop(0.35, "rgba(255,255,255,0.18)");
          vertical.addColorStop(0.5, "rgba(255,255,255,0.95)");
          vertical.addColorStop(0.65, "rgba(255,255,255,0.18)");
          vertical.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = vertical;
          ctx.fillRect(-2.5, -30, 5, 60);
          const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 12);
          glow.addColorStop(0, "rgba(255,255,255,1)");
          glow.addColorStop(0.18, "rgba(255,255,255,1)");
          glow.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = glow;
          ctx.beginPath(); ctx.arc(0, 0, 12, 0, Math.PI * 2); ctx.fill();
        }
        break;
      case 9:
        for (let index = 0; index < 8; index += 1) {
          const angle = index * Math.PI / 4;
          const inner = 3;
          const outer = index % 2 === 0 ? 29 : 20;
          ctx.beginPath();
          ctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
          ctx.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer);
          ctx.lineWidth = index % 2 === 0 ? 2 : 1.25;
          ctx.stroke();
        }
        break;
      case 10:
        {
          const points = 14;
          ctx.beginPath();
          for (let index = 0; index <= points; index += 1) {
            const angle = (index / points) * Math.PI * 2 - Math.PI / 2;
            const radius = 18 + ((index * 11) % 5) * 2.2;
            const x = Math.cos(angle) * radius;
            const y = Math.sin(angle) * radius;
            if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.closePath();
          ctx.fill();
          const inner = ctx.createRadialGradient(0, 0, 1, 0, 0, 18);
          inner.addColorStop(0, "rgba(255,255,255,1)");
          inner.addColorStop(1, "rgba(255,255,255,0.25)");
          ctx.fillStyle = inner;
          ctx.beginPath(); ctx.arc(0, 0, 16, 0, Math.PI * 2); ctx.fill();
        }
        break;
      case 11:
        for (const [x, y, radius] of [[-12, 5, 14], [7, -6, 17], [16, 8, 13], [-16, -9, 12], [2, 12, 12]]) {
          ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
        }
        break;
      case 12:
        for (const [x, y, radius, alpha] of [
          [-14, 8, 13, 0.28], [0, 3, 16, 0.22], [14, 10, 12, 0.24],
          [-8, -10, 11, 0.18], [8, -12, 13, 0.20]
        ]) {
          const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
          gradient.addColorStop(0, `rgba(255,255,255,${alpha})`);
          gradient.addColorStop(0.55, `rgba(255,255,255,${alpha * 0.8})`);
          gradient.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = gradient;
          ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
        }
        break;
      case 13:
        {
          ctx.beginPath();
          for (let index = 0; index < 6; index += 1) {
            const angle = -Math.PI / 2 + index * Math.PI / 3;
            const x = Math.cos(angle) * 20;
            const y = Math.sin(angle) * 20;
            if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.closePath();
          const gradient = ctx.createRadialGradient(0, 0, 2, 0, 0, 22);
          gradient.addColorStop(0, "rgba(255,255,255,0.95)");
          gradient.addColorStop(0.65, "rgba(255,255,255,0.8)");
          gradient.addColorStop(1, "rgba(255,255,255,0.25)");
          ctx.fillStyle = gradient;
          ctx.fill();
          ctx.lineWidth = 1.5;
          for (let index = 0; index < 6; index += 1) {
            const angle = index * Math.PI / 3;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(Math.cos(angle) * 24, Math.sin(angle) * 24);
            ctx.stroke();
          }
        }
        break;
    }
    ctx.restore();
  }
  textureCache.set(normalized, canvas);
  return canvas;
}

export function getBuiltinParticleTextureSource(texture: number): HTMLImageElement | HTMLCanvasElement {
  const normalized = Math.max(0, Math.min(13, Math.round(finite(texture, 7))));
  const image = particleImageCache.get(normalized);
  if (image && image.complete && image.naturalWidth > 0) return image;
  return createBuiltinTextureCanvas(normalized);
}

export class ParticleFixedStepSimulation {
  particles: SimParticle[] = [];
  private timers: number[] = [];
  private delays: number[] = [];

  reset() {
    this.particles = [];
    this.timers = [];
    this.delays = [];
  }

  burst(system: ParticleSystem, emitterIndices?: number[]) {
    const emitters = Array.isArray(system?.emitters) ? system.emitters : [];
    const indices = emitterIndices && emitterIndices.length
      ? emitterIndices
      : emitters.map((_, index) => index);
    for (const index of indices) {
      const emitter = emitters[index];
      if (emitter && emitter.enabled !== false) this.spawnBurst(emitter, index);
    }
  }

  update(deltaSteps: number, system: ParticleSystem) {
    const emitters = Array.isArray(system?.emitters) ? system.emitters : [];
    if (emitters.length > this.timers.length) {
      this.timers.length = emitters.length;
      this.delays.length = emitters.length;
    }

    for (let index = 0; index < emitters.length; index += 1) {
      const emitter = emitters[index];
      if (!emitter || emitter.enabled === false) continue;
      if (emitter.mode !== 0) continue;

      this.delays[index] = finite(this.delays[index], -1);
      if (this.delays[index] < 0) {
        const delayMin = finite(emitter.emitDelayMin, 0);
        const delayMax = finite(emitter.emitDelayMax, 0);
        this.delays[index] = unitSeconds(randomRange(delayMin, delayMax), finite(emitter.emitDelayUnits, 0));
      }
      if (this.delays[index] > 0) {
        this.delays[index] -= deltaSteps;
        continue;
      }

      const intervalMin = finite(emitter.emitIntervalMin, 0);
      const intervalMax = finite(emitter.emitIntervalMax, 0);
      const intervalSeconds = unitSeconds(randomRange(intervalMin, intervalMax), finite(emitter.emitIntervalUnits, 0));
      this.timers[index] = finite(this.timers[index], 0) + deltaSteps;
      const interval = Math.max(deltaSteps, intervalSeconds);
      if (this.timers[index] >= interval) {
        this.timers[index] -= interval;
        this.spawnBurst(emitter, index);
      }
    }

    // Stable compaction keeps spawn order without shifting the tail per death.
    let survivors = 0;
    for (let particleIndex = 0; particleIndex < this.particles.length; particleIndex++) {
      const particle = this.particles[particleIndex];
      particle.ageSteps += deltaSteps * 60;
      if (particle.ageSteps >= particle.lifetimeSteps) {
        continue;
      }

      const emitter = emitters[particle.emitterIndex];
      if (emitter) {
        const gravityForce = finite(emitter.gravityForce, 0);
        const gravityAngle = finite(emitter.gravityDirection, 270) * Math.PI / 180;
        particle.vx += Math.cos(gravityAngle) * gravityForce * deltaSteps * 60;
        particle.vy -= Math.sin(gravityAngle) * gravityForce * deltaSteps * 60;

        const directionIncrease = finite(emitter.directionIncrease, 0);
        if (directionIncrease !== 0) {
          particle.angle += directionIncrease * deltaSteps * 60;
          particle.speed += finite(emitter.speedIncrease, 0) * deltaSteps * 60;
          particle.vx = Math.cos(particle.angle * Math.PI / 180) * particle.speed;
          particle.vy = -Math.sin(particle.angle * Math.PI / 180) * particle.speed;
        } else {
          particle.speed += finite(emitter.speedIncrease, 0) * deltaSteps * 60;
          particle.vx += Math.cos(particle.angle * Math.PI / 180) * finite(emitter.speedIncrease, 0) * deltaSteps * 60;
          particle.vy -= Math.sin(particle.angle * Math.PI / 180) * finite(emitter.speedIncrease, 0) * deltaSteps * 60;
        }

        particle.size += particle.sizeIncrease * deltaSteps * 60;
        particle.orientation += particle.orientationIncrease * deltaSteps * 60;
      }

      particle.x += particle.vx * deltaSteps * 60;
      particle.y += particle.vy * deltaSteps * 60;
      this.particles[survivors++] = particle;
    }
    this.particles.length = survivors;
  }

  private spawnBurst(emitter: ParticleEmitter, emitterIndex: number) {
    // Bound live preview memory even for malformed emit counts or lifetimes.
    const count = Math.min(20000 - this.particles.length, Math.max(0, Math.round(finite(emitter.emitCount, 1))));
    for (let index = 0; index < count; index += 1) {
      const offset = spawnOffset(emitter);
      const lifetimeMin = finite(emitter.lifetimeMin, 80);
      const lifetimeMax = finite(emitter.lifetimeMax, 80);
      const lifetimeSteps = Math.max(1, randomRange(lifetimeMin, lifetimeMax));
      const headPosition = Math.max(0, finite(emitter.headPosition, 0));
      const speed = randomWiggle(randomRange(finite(emitter.speedMin, 5), finite(emitter.speedMax, 5)), finite(emitter.speedWiggle, 0));
      const angle = randomWiggle(randomRange(finite(emitter.directionMin, 80), finite(emitter.directionMax, 80)), finite(emitter.directionWiggle, 0));
      const size = randomWiggle(randomRange(finite(emitter.sizeMin, 1), finite(emitter.sizeMax, 1)), finite(emitter.sizeWiggle, 0));
      const orientation = randomWiggle(randomRange(finite(emitter.orientationMin, 0), finite(emitter.orientationMax, 0)), finite(emitter.orientationWiggle, 0));

      this.particles.push({
        emitterIndex,
        x: offset.x,
        y: offset.y,
        speed,
        angle,
        vx: Math.cos(angle * Math.PI / 180) * speed,
        vy: -Math.sin(angle * Math.PI / 180) * speed,
        size: Math.max(0, size),
        sizeIncrease: finite(emitter.sizeIncrease, 0),
        scaleX: finite(emitter.scaleX, 1),
        scaleY: finite(emitter.scaleY, 1),
        orientation,
        orientationIncrease: finite(emitter.orientationIncrease, 0),
        orientationRelative: emitter.orientationRelative === true,
        lifetimeSteps,
        ageSteps: Math.min(lifetimeSteps - 1, lifetimeSteps * headPosition),
        startColour: finite(emitter.startColour, 4294967295),
        midColour: finite(emitter.midColour, 4294967295),
        endColour: finite(emitter.endColour, 4294967295),
        additiveBlend: emitter.additiveBlend === true,
        texture: finite(emitter.texture, 7),
        spriteName: emitter.spriteId?.name || null,
        spriteFrame: emitter.spriteRandom === true ? Math.floor(Math.random() * 0x7fffffff) : 0,
        seed: Math.random()
      });
    }
  }

  get count() {
    return this.particles.length;
  }
}
