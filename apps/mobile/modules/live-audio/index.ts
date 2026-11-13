import { requireOptionalNativeModule } from "expo";

const audio = requireOptionalNativeModule<{ setSpeaker(on: boolean): void }>("LiveAudio");
export const setSpeaker = (on: boolean) => audio?.setSpeaker(on);
