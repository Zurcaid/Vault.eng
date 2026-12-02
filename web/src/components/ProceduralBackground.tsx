"use client";

import { useEffect, useRef } from "react";
import { useTheme, type ThemeMode } from "./ThemeProvider";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  baseVx: number;
  baseVy: number;
  radius: number;
  isPrimary: boolean;
  isDiamond: boolean;
  alpha: number;
}

interface Palette {
  bgStart: string;
  bgMid: string;
  bgEnd: string;
  primaryRgb: string;
  secondaryRgb: string;
  lineBaseAlpha: number;
  lineMouseAlpha: number;
  cursorGlow: string;
  dialStroke: string;
}

const PALETTES: Record<ThemeMode, Palette> = {
  dark: {
    bgStart: "#1B1713",
    bgMid: "#141210",
    bgEnd: "#0F0D0B",
    primaryRgb: "212, 175, 99", // #D4AF63
    secondaryRgb: "166, 124, 82", // #A67C52
    lineBaseAlpha: 0.13,
    lineMouseAlpha: 0.22,
    cursorGlow: "rgba(212, 175, 99, 0.065)",
    dialStroke: "rgba(212, 175, 99, 0.045)",
  },
  light: {
    bgStart: "#F9F5EC",
    bgMid: "#F6F1E7",
    bgEnd: "#EDE4D5",
    primaryRgb: "140, 102, 57", // #8C6639
    secondaryRgb: "184, 150, 104", // #B89668
    lineBaseAlpha: 0.14,
    lineMouseAlpha: 0.22,
    cursorGlow: "rgba(140, 102, 57, 0.055)",
    dialStroke: "rgba(124, 88, 54, 0.055)",
  },
};

function createParticles(width: number, height: number): Particle[] {
  const count = Math.min(68, Math.max(40, Math.floor((width * height) / 26000)));
  const particles: Particle[] = [];

  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.8;
    const speed = 0.12 + Math.random() * 0.22;
    const baseVx = Math.cos(angle) * speed;
    const baseVy = Math.sin(angle) * speed;

    particles.push({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: baseVx,
      vy: baseVy,
      baseVx,
      baseVy,
      radius: 1.15 + Math.random() * 1.25,
      isPrimary: i % 3 !== 0,
      isDiamond: i % 5 === 0,
      alpha: 0.38 + Math.random() * 0.38,
    });
  }

  return particles;
}

export function ProceduralBackground() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { theme } = useTheme();
  const themeRef = useRef<ThemeMode>(theme);

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let prefersReducedMotion = motionQuery.matches;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let particles = createParticles(width, height);
    let rafId: number | null = null;
    let resizeTimer: number | null = null;

    const mouse = {
      x: -9999,
      y: -9999,
      active: false,
    };

    const resizeCanvas = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      particles = createParticles(width, height);
    };

    const drawBackdrop = (palette: Palette) => {
      const grad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.18,
        40,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.85,
      );
      grad.addColorStop(0, palette.bgStart);
      grad.addColorStop(0.55, palette.bgMid);
      grad.addColorStop(1, palette.bgEnd);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      // Subtle architectural vault dial geometry in upper corner
      ctx.save();
      ctx.strokeStyle = palette.dialStroke;
      ctx.lineWidth = 1;
      const cx = width * 0.88;
      const cy = height * 0.14;
      for (const r of [140, 220, 310]) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();

      // Subtle warm mouse aura
      if (mouse.active && !prefersReducedMotion) {
        const aura = ctx.createRadialGradient(
          mouse.x,
          mouse.y,
          0,
          mouse.x,
          mouse.y,
          210,
        );
        aura.addColorStop(0, palette.cursorGlow);
        aura.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = aura;
        ctx.fillRect(mouse.x - 210, mouse.y - 210, 420, 420);
      }
    };

    const renderFrame = (animate: boolean) => {
      const palette = PALETTES[themeRef.current];
      drawBackdrop(palette);

      const connectDist = 148;
      const connectDistSq = connectDist * connectDist;
      const mouseRadius = 175;
      const mouseRadiusSq = mouseRadius * mouseRadius;

      if (animate) {
        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];

          if (mouse.active) {
            const dx = p.x - mouse.x;
            const dy = p.y - mouse.y;
            const distSq = dx * dx + dy * dy;
            if (distSq < mouseRadiusSq && distSq > 1) {
              const dist = Math.sqrt(distSq);
              const force = (1 - dist / mouseRadius) * 0.12;
              p.vx += (dx / dist) * force;
              p.vy += (dy / dist) * force;
            }
          }

          // Smooth damping back toward steady architectural drift
          p.vx += (p.baseVx - p.vx) * 0.035;
          p.vy += (p.baseVy - p.vy) * 0.035;

          p.x += p.vx;
          p.y += p.vy;

          // Seamless edge wrapping
          const pad = 24;
          if (p.x < -pad) p.x = width + pad;
          else if (p.x > width + pad) p.x = -pad;
          if (p.y < -pad) p.y = height + pad;
          else if (p.y > height + pad) p.y = -pad;
        }
      }

      // Draw fine geometric constellation connections
      ctx.lineWidth = 0.75;
      for (let i = 0; i < particles.length; i++) {
        const a = particles[i];

        // Connection to cursor when nearby
        if (mouse.active && !prefersReducedMotion) {
          const mdx = a.x - mouse.x;
          const mdy = a.y - mouse.y;
          const mDistSq = mdx * mdx + mdy * mdy;
          if (mDistSq < mouseRadiusSq) {
            const ratio = 1 - Math.sqrt(mDistSq) / mouseRadius;
            ctx.strokeStyle = `rgba(${palette.primaryRgb}, ${(ratio * palette.lineMouseAlpha).toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(mouse.x, mouse.y);
            ctx.stroke();
          }
        }

        for (let j = i + 1; j < particles.length; j++) {
          const b = particles[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < connectDistSq) {
            const dist = Math.sqrt(distSq);
            let opacity = (1 - dist / connectDist) * palette.lineBaseAlpha;

            // Gently illuminate edges inside cursor radius
            if (mouse.active && !prefersReducedMotion) {
              const midX = (a.x + b.x) * 0.5 - mouse.x;
              const midY = (a.y + b.y) * 0.5 - mouse.y;
              const midDistSq = midX * midX + midY * midY;
              if (midDistSq < mouseRadiusSq) {
                const boost = 1 - Math.sqrt(midDistSq) / mouseRadius;
                opacity = Math.min(0.24, opacity + boost * 0.09);
              }
            }

            const rgb =
              a.isPrimary && b.isPrimary
                ? palette.primaryRgb
                : palette.secondaryRgb;
            ctx.strokeStyle = `rgba(${rgb}, ${opacity.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }

      // Draw metallic dust & architectural diamond nodes
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        const rgb = p.isPrimary ? palette.primaryRgb : palette.secondaryRgb;
        let alpha = p.alpha;

        if (mouse.active && !prefersReducedMotion) {
          const dx = p.x - mouse.x;
          const dy = p.y - mouse.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < mouseRadiusSq) {
            const boost = 1 - Math.sqrt(distSq) / mouseRadius;
            alpha = Math.min(0.95, alpha + boost * 0.35);
          }
        }

        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        if (p.isDiamond) {
          const s = p.radius * 1.45;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y - s);
          ctx.lineTo(p.x + s, p.y);
          ctx.lineTo(p.x, p.y + s);
          ctx.lineTo(p.x - s, p.y);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    const tick = () => {
      if (document.hidden || prefersReducedMotion) {
        rafId = null;
        return;
      }
      renderFrame(true);
      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (prefersReducedMotion) {
        renderFrame(false);
        return;
      }
      if (rafId === null && !document.hidden) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const handleMouseMove = (e: MouseEvent) => {
      mouse.x = e.clientX;
      mouse.y = e.clientY;
      mouse.active = true;
    };

    const handleMouseLeave = () => {
      mouse.active = false;
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        startLoop();
      }
    };

    const handleResize = () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeCanvas();
        if (prefersReducedMotion) renderFrame(false);
      }, 120);
    };

    const handleMotionChange = (e: MediaQueryListEvent) => {
      prefersReducedMotion = e.matches;
      if (prefersReducedMotion) {
        stopLoop();
        renderFrame(false);
      } else {
        startLoop();
      }
    };

    resizeCanvas();
    startLoop();

    window.addEventListener("mousemove", handleMouseMove, { passive: true });
    window.addEventListener("mouseleave", handleMouseLeave);
    window.addEventListener("blur", handleMouseLeave);
    window.addEventListener("resize", handleResize);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    motionQuery.addEventListener("change", handleMotionChange);

    return () => {
      stopLoop();
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseleave", handleMouseLeave);
      window.removeEventListener("blur", handleMouseLeave);
      window.removeEventListener("resize", handleResize);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      motionQuery.removeEventListener("change", handleMotionChange);
    };
  }, []);

  // Re-render static frame immediately when theme changes under reduced motion
  useEffect(() => {
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!motionQuery.matches) return;
    window.dispatchEvent(new Event("resize"));
  }, [theme]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 -z-10 h-full w-full pointer-events-none"
    />
  );
}
