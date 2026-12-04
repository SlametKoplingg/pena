# Kode intro Remotion Arbiter — dari Claude (RAJA IBLIS)

Chat: https://claude.ai/chat/9297a751-9af6-4264-a11d-a7f65b0730e9 ("Remotion logo intro for Arbiter")
Diminta 4 Des ~08:19 WIB, diterima 4 Des ~08:21 WIB.
Font: Anallop.ttf di public/fonts/Anallop.ttf. Lisensi Anallop kemungkinan personal-use only — cek sebelum pemakaian komersial.

## src/ArbiterIntro.tsx

```tsx
// src/ArbiterIntro.tsx
import React from "react";
import {
  AbsoluteFill,
  Easing,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
  continueRender,
  delayRender,
} from "remotion";

export type ArbiterIntroProps = {
  word: string;
  accent: string;
  background: string;
  textColor: string;
};

export const arbiterIntroDefaults: ArbiterIntroProps = {
  word: "arbiter",
  accent: "#3DDC97", // calm mint-green accent
  background: "#07090D", // near-black
  textColor: "#EEF2F6",
};

const FONT_FAMILY = "Anallop";

// Load the font once, block rendering until it is ready.
const useAnallop = () => {
  const [handle] = React.useState(() => delayRender("Loading Anallop font"));

  React.useEffect(() => {
    const font = new FontFace(
      FONT_FAMILY,
      `url(${staticFile("fonts/Anallop.ttf")}) format("truetype")`
    );
    font
      .load()
      .then(() => {
        document.fonts.add(font);
        continueRender(handle);
      })
      .catch((err) => {
        console.error("Anallop font failed to load", err);
        continueRender(handle); // fall back to sans-serif instead of hanging
      });
  }, [handle]);
};

export const ArbiterIntro: React.FC<Partial<ArbiterIntroProps>> = (props) => {
  const { word, accent, background, textColor } = {
    ...arbiterIntroDefaults,
    ...props,
  };

  useAnallop();

  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const letters = Array.from(word.toLowerCase());
  const count = letters.length;

  // Timing (in frames @30fps)
  const startDelay = 10; // brief calm before the bloom
  const stagger = 4; // frames between letter starts (overlapping)
  const letterDuration = 28; // each letter's entrance length
  const bloomEnd = startDelay + (count - 1) * stagger + letterDuration;

  // Background: slow breathing glow behind the word
  const glow = interpolate(frame, [0, bloomEnd, durationInFrames], [0, 0.55, 0.4], {
    extrapolateRight: "clamp",
    extrapolateLeft: "clamp",
  });
  const glowScale = interpolate(frame, [0, durationInFrames], [0.9, 1.08]);

  // Accent line under the word
  const lineProgress = interpolate(
    frame,
    [bloomEnd - 14, bloomEnd + 14],
    [0, 1],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: Easing.bezier(0.22, 1, 0.36, 1),
    }
  );

  // Gentle overall drift so the finished word never feels frozen
  const drift = interpolate(frame, [0, durationInFrames], [0, -6]);
  const trackingDrift = interpolate(frame, [0, durationInFrames], [0.02, 0.06]);

  // Fade out the very last few frames for clean looping/cuts
  const outro = interpolate(
    frame,
    [durationInFrames - 8, durationInFrames],
    [1, 0.0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );

  return (
    <AbsoluteFill
      style={{
        background,
        justifyContent: "center",
        alignItems: "center",
        overflow: "hidden",
      }}
    >
      {/* Soft accent glow */}
      <div
        style={{
          position: "absolute",
          width: 1100,
          height: 1100,
          borderRadius: "50%",
          background: `radial-gradient(circle, ${accent}33 0%, ${accent}0F 38%, transparent 68%)`,
          opacity: glow,
          transform: `scale(${glowScale})`,
          filter: "blur(30px)",
        }}
      />

      {/* Faint grid, dashboard feel */}
      <AbsoluteFill
        style={{
          backgroundImage:
            "linear-gradient(rgba(255,255,255,0.025) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.025) 1px, transparent 1px)",
          backgroundSize: "80px 80px",
          maskImage:
            "radial-gradient(ellipse at center, black 20%, transparent 70%)",
          WebkitMaskImage:
            "radial-gradient(ellipse at center, black 20%, transparent 70%)",
          opacity: 0.9,
        }}
      />

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          transform: `translateY(${drift}px)`,
          opacity: outro,
        }}
      >
        {/* The word */}
        <div
          style={{
            display: "flex",
            fontFamily: `${FONT_FAMILY}, "Inter", system-ui, sans-serif`,
            fontSize: 240,
            lineHeight: 1,
            letterSpacing: `${trackingDrift}em`,
            color: textColor,
          }}
        >
          {letters.map((char, i) => {
            const local = frame - startDelay - i * stagger;

            const t = interpolate(local, [0, letterDuration], [0, 1], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: Easing.bezier(0.16, 1, 0.3, 1), // soft ease-out
            });

            const opacity = interpolate(t, [0, 0.6], [0, 1], {
              extrapolateRight: "clamp",
            });
            const y = (1 - t) * 38; // rise from below
            const blur = (1 - t) * 18; // blur-to-sharp
            const scale = 0.94 + t * 0.06;

            // A brief accent tint that settles to the text color as the letter lands
            const tint = interpolate(t, [0, 0.55, 1], [1, 0.6, 0], {
              extrapolateRight: "clamp",
            });

            return (
              <span
                key={`${char}-${i}`}
                style={{
                  display: "inline-block",
                  whiteSpace: "pre",
                  opacity,
                  transform: `translateY(${y}px) scale(${scale})`,
                  filter: `blur(${blur}px)`,
                  color: mix(textColor, accent, tint),
                  willChange: "transform, opacity, filter",
                }}
              >
                {char}
              </span>
            );
          })}
        </div>

        {/* Accent line */}
        <div
          style={{
            marginTop: 36,
            height: 3,
            width: 520,
            borderRadius: 2,
            background: `linear-gradient(90deg, transparent, ${accent}, transparent)`,
            transform: `scaleX(${lineProgress})`,
            opacity: lineProgress,
            boxShadow: `0 0 24px ${accent}66`,
          }}
        />
      </div>
    </AbsoluteFill>
  );
};

// --- tiny hex color mixer (a -> b by amount 0..1) ---
function mix(a: string, b: string, amount: number): string {
  const pa = hexToRgb(a);
  const pb = hexToRgb(b);
  const r = Math.round(pa[0] + (pb[0] - pa[0]) * amount);
  const g = Math.round(pa[1] + (pb[1] - pa[1]) * amount);
  const bl = Math.round(pa[2] + (pb[2] - pa[2]) * amount);

  return `rgb(${r}, ${g}, ${bl})`;
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const full =
    h.length === 3
      ? h
          .split("")
          .map((c) => c + c)
          .join("")
      : h;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
```

## src/Root.tsx

```tsx
// src/Root.tsx
import React from "react";
import { Composition } from "remotion";
import { ArbiterIntro, arbiterIntroDefaults } from "./ArbiterIntro";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="ArbiterIntro"
        component={ArbiterIntro}
        durationInFrames={90} // 3 seconds @ 30fps
        fps={30}
        width={1920}
        height={1080}
        defaultProps={arbiterIntroDefaults}
      />
    </>
  );
};
```

## Catatan font (dari Claude)

Place Anallop.ttf at public/fonts/Anallop.ttf. The component loads it with the browser FontFace API via staticFile() and holds rendering with delayRender() until the font is ready, so no frame renders with a fallback font. If the file is missing, it logs an error and falls back to Inter/system sans-serif rather than hanging.
