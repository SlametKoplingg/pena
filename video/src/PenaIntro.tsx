// src/PenaIntro.tsx
import React from "react";
import {
  AbsoluteFill,
  Easing,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
  continueRender,
  delayRender,
} from "remotion";

export type PenaIntroProps = {
  word: string;
  accent: string;
  background: string;
  textColor: string;
};

export const penaIntroDefaults: PenaIntroProps = {
  word: "pena",
  accent: "#3DDC97", // calm mint-green accent (background glow only)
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

// Per-letter entrances — every letter arrives in its OWN way, starting close
// together so they animate as a group, never one-by-one like typing.
const LETTER_STARTS = [8, 12, 16, 20];
const LETTER_DURATION = 32;

const letterStart = (i: number): number =>
  LETTER_STARTS[Math.min(i, LETTER_STARTS.length - 1)] +
  Math.max(0, i - (LETTER_STARTS.length - 1)) * 4;

export const PenaIntro: React.FC<Partial<PenaIntroProps>> = (props) => {
  const { word, accent, background, textColor } = {
    ...penaIntroDefaults,
    ...props,
  };

  useAnallop();

  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const letters = Array.from(word.toLowerCase());
  const count = letters.length;

  // End of the last letter's entrance (drives the background glow).
  const bloomEnd =
    letterStart(count - 1) + LETTER_DURATION;

  // Background: slow breathing glow behind the word
  const glow = interpolate(frame, [0, bloomEnd, durationInFrames], [0, 0.55, 0.4], {
    extrapolateRight: "clamp",
    extrapolateLeft: "clamp",
  });
  const glowScale = interpolate(frame, [0, durationInFrames], [0.9, 1.08]);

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
            const start = letterStart(i);
            const local = frame - start;
            const t = interpolate(local, [0, LETTER_DURATION], [0, 1], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: Easing.out(Easing.quad),
            });
            const opacity = interpolate(t, [0, 0.25], [0, 1], {
              extrapolateRight: "clamp",
            });

            return (
              <span
                key={`${char}-${i}`}
                style={{
                  display: "inline-block",
                  whiteSpace: "pre",
                  opacity,
                  ...letterMotion(i, t, local, fps),
                  willChange: "transform, opacity",
                }}
              >
                {char}
              </span>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
};

// One distinct entrance per letter (index cycles for longer words).
// p: slide in from the left
// e: drop from above with a soft bounce
// n: scale up from small with a back-ease overshoot
// a: slide in from the right with a small rotation
function letterMotion(
  i: number,
  t: number,
  localFrame: number,
  fps: number
): React.CSSProperties {
  switch (i % 4) {
    case 0: {
      const x = interpolate(t, [0, 1], [-140, 0], {
        easing: Easing.out(Easing.quad),
        extrapolateRight: "clamp",
      });
      return { transform: `translateX(${x}px)` };
    }
    case 1: {
      const s = spring({
        frame: localFrame,
        fps,
        config: { damping: 11, stiffness: 140 },
      });
      const y = (1 - s) * -180;
      return { transform: `translateY(${y}px)` };
    }
    case 2: {
      const scale = interpolate(t, [0, 1], [0.3, 1], {
        easing: Easing.bezier(0.34, 1.56, 0.64, 1), // back-out overshoot
        extrapolateRight: "clamp",
      });
      return { transform: `scale(${scale})` };
    }
    default: {
      const x = interpolate(t, [0, 1], [140, 0], {
        easing: Easing.out(Easing.quad),
        extrapolateRight: "clamp",
      });
      const rotate = interpolate(t, [0, 1], [-10, 0], {
        easing: Easing.out(Easing.quad),
        extrapolateRight: "clamp",
      });
      return { transform: `translateX(${x}px) rotate(${rotate}deg)` };
    }
  }
}
