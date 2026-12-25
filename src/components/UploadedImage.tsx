"use client";

import Image, { type ImageProps } from "next/image";

const passthroughLoader: NonNullable<ImageProps["loader"]> = ({ src }) => src;

/**
 * Render user-managed upload and catalog images without restricting their hosts.
 * Passthrough loading preserves those URLs while retaining next/image layout and
 * lazy-loading behavior; optimization is intentionally disabled for these assets.
 */
type UploadedImageProps = Omit<ImageProps, "loader" | "unoptimized" | "alt"> & { alt: string };

export function UploadedImage({ alt, ...props }: UploadedImageProps) {
  return <Image {...props} alt={alt} loader={passthroughLoader} unoptimized />;
}
