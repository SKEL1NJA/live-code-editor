import { z } from "zod";

export const RoomRoleSchema = z.enum(["OWNER", "EDITOR", "VIEWER"]);
export type RoomRole = z.infer<typeof RoomRoleSchema>;

export const AssignableRoomRoleSchema = z.enum(["EDITOR", "VIEWER"]);
export type AssignableRoomRole = z.infer<typeof AssignableRoomRoleSchema>;

export const LanguageSchema = z.enum(["cpp", "python", "java", "javascript"]);
export type Language = z.infer<typeof LanguageSchema>;

export const UuidSchema = z.string().uuid();

const SafeFileNameSchema = z
  .string()
  .trim()
  .min(1, "File name is required")
  .max(120, "File name is too long")
  .refine(
    (name) => !name.includes("/") && !name.includes("\\") && !name.includes(".."),
    "File name cannot contain path separators"
  );

export const RegisterSchema = z.object({
  email: z.string().trim().email().max(254).transform((v) => v.toLowerCase()),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  displayName: z.string().trim().min(1, "Display name is required").max(80),
});
export type RegisterInput = z.infer<typeof RegisterSchema>;

export const LoginSchema = z.object({
  email: z.string().trim().email().max(254).transform((v) => v.toLowerCase()),
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof LoginSchema>;

export const CreateRoomSchema = z.object({
  name: z.string().trim().min(1, "Room name is required").max(100),
});
export type CreateRoomInput = z.infer<typeof CreateRoomSchema>;

export const AddMemberSchema = z.object({
  email: z.string().trim().email().max(254).transform((v) => v.toLowerCase()),
  role: AssignableRoomRoleSchema,
});
export type AddMemberInput = z.infer<typeof AddMemberSchema>;

export const UpdateMemberRoleSchema = z.object({
  role: AssignableRoomRoleSchema,
});
export type UpdateMemberRoleInput = z.infer<typeof UpdateMemberRoleSchema>;

export const CreateFileSchema = z.object({
  name: SafeFileNameSchema,
  language: LanguageSchema,
  content: z.string().max(500_000).optional(),
});
export type CreateFileInput = z.infer<typeof CreateFileSchema>;

export const RenameFileSchema = z.object({
  name: SafeFileNameSchema,
});
export type RenameFileInput = z.infer<typeof RenameFileSchema>;

export const ExecuteCodeSchema = z.object({
  stdin: z.string().max(65_536).optional(),
});
export type ExecuteCodeInput = z.infer<typeof ExecuteCodeSchema>;

