import mongoose, { Schema, type HydratedDocument } from 'mongoose';

export interface UserRecord {
  name: string;
  email: string;
  passwordHash: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  updatedAt: string;
}

const userSchema = new Schema<UserRecord>(
  {
    name: { type: String, required: true, trim: true },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    },
    passwordHash: { type: String, required: true, select: false },
  },
  { timestamps: true },
);

userSchema.index({ email: 1 }, { unique: true });
userSchema.set('toJSON', {
  transform: (_document, result) => {
    delete (result as Partial<UserRecord>).passwordHash;
    return result;
  },
});

export const User = mongoose.model<UserRecord>('User', userSchema);

export function toPublicUser(user: HydratedDocument<UserRecord>): PublicUser {
  return {
    id: user.id as string,
    name: user.name,
    email: user.email,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}
