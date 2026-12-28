import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

/** Joins class names, letting a later Tailwind class win over an earlier one, as shadcn's components do. */
export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));
