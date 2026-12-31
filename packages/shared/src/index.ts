import { z } from "zod";

export const RoomRoleSchema = z.enum(["OWNER", "EDITOR", "VIEWER"]);
export type RoomRole = z.infer<typeof RoomRoleSchema>;

export const LanguageSchema = z.enum(["cpp", "python", "java", "javascript"]);
export type Language = z.infer<typeof LanguageSchema>;
