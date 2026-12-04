// src/Root.tsx
import React from "react";
import { Composition } from "remotion";
import { PenaIntro, penaIntroDefaults } from "./PenaIntro";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="PenaIntro"
        component={PenaIntro}
        durationInFrames={90} // 3 seconds @ 30fps
        fps={30}
        width={1920}
        height={1080}
        defaultProps={penaIntroDefaults}
      />
    </>
  );
};
