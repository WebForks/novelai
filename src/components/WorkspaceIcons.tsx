import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

export function SendIcon(props: IconProps) {
  return <svg viewBox="0 0 7 9" aria-hidden="true" {...props}><path d="M0 0 7 4.5 0 9V6.5l3-2-3-2V0Z" fill="currentColor" /></svg>;
}

export function UndoIcon(props: IconProps) {
  return <svg viewBox="0 0 24 10" aria-hidden="true" {...props}><path d="M12.558 0C9.388 0 6.518 1.238 4.305 3.25L2.045.888C1.292.1 0 .65 0 1.763V8.75C0 9.438.538 10 1.196 10h6.685c1.065 0 1.603-1.35.85-2.138L6.446 5.475c1.663-1.45 3.78-2.35 6.123-2.35 3.78 0 7.045 2.3 8.6 5.625.322.7 1.087 1.05 1.793.8.849-.288 1.28-1.3.897-2.15C21.802 3.025 17.52 0 12.558 0Z" fill="currentColor" /></svg>;
}

export function RedoIcon(props: IconProps) {
  return <svg viewBox="0 0 24 10" aria-hidden="true" {...props}><path d="M11.443 0c3.169 0 6.039 1.238 8.252 3.25l2.26-2.362C22.708.1 24 .65 24 1.763V8.75c0 .688-.538 1.25-1.196 1.25h-6.685c-1.065 0-1.603-1.35-.85-2.138l2.285-2.387c-1.663-1.45-3.78-2.35-6.123-2.35-3.78 0-7.045 2.3-8.6 5.625-.322.7-1.087 1.05-1.793.8-.849-.288-1.28-1.3-.897-2.15C2.198 3.025 6.48 0 11.443 0Z" fill="currentColor" /></svg>;
}

export function RetryIcon(props: IconProps) {
  return <svg viewBox="0 0 16 16" aria-hidden="true" {...props}><path d="M13.9 2.1v4.2H9.7l1.55-1.55A4.75 4.75 0 1 0 12.6 9h1.8a6.5 6.5 0 1 1-1.9-5.6l1.4-1.3Z" fill="currentColor" /></svg>;
}

export function BookIcon(props: IconProps) {
  return <svg viewBox="0 0 15 16" aria-hidden="true" {...props}><path d="M0 2.4v11.2C0 15.36 1.495 16 2.5 16H15v-1.6H2.51c-.385-.01-.843-.4-.843-1.4s.458-1.49.843-1.5H15V1.6C15 .718 14.253 0 13.333 0H2.5C1.495 0 0 .64 0 2.4Z" fill="currentColor" /></svg>;
}

export function TitleDieIcon(props: IconProps) {
  return <svg viewBox="0 0 14 14" aria-hidden="true" {...props}><path fill="currentColor" d="M11.2 0A2.8 2.8 0 0 1 14 2.8v8.4a2.8 2.8 0 0 1-2.8 2.8H2.8A2.8 2.8 0 0 1 0 11.2V2.8A2.8 2.8 0 0 1 2.8 0h8.4Zm0 1.4H2.8a1.4 1.4 0 0 0-1.4 1.4v8.4a1.4 1.4 0 0 0 1.4 1.4h8.4a1.4 1.4 0 0 0 1.4-1.4V2.8a1.4 1.4 0 0 0-1.4-1.4ZM9.9 8.6a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8ZM7 5.6a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8ZM4 2.59a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8Z" /></svg>;
}

export function SlidersIcon(props: IconProps) {
  return <svg viewBox="0 0 42 38" aria-hidden="true" {...props}><path d="M23.1 4.22H42v4.23H23.1V4.22ZM0 8.45h14.7v4.22h4.2V0h-4.2v4.22H0v4.23Zm14.7 21.1H42v4.23H14.7v-4.23Zm21-12.66H42v4.22h-6.3v-4.22Zm-4.2 8.44V12.69h-4.2v4.2H0v4.22h27.3v4.22h4.2ZM10.5 38V25.33H6.3v4.22H0v4.23h6.3V38h4.2Z" fill="currentColor" /></svg>;
}
