/** Metadata supplied by a caller for an existing workflow artifact. */
export interface WorkflowArtifactMetadata {
  name: string;
  sizeInBytes: number;
}

/** Project caller-provided metadata with explicit reporting bounds. */
export function projectWorkflowArtifactMetadata(
  artifacts: readonly WorkflowArtifactMetadata[],
  limits: { maxArtifacts: number; maxSizeInBytes: number },
): WorkflowArtifactMetadata[] {
  if (
    !Number.isSafeInteger(limits.maxArtifacts) ||
    limits.maxArtifacts < 0 ||
    !Number.isSafeInteger(limits.maxSizeInBytes) ||
    limits.maxSizeInBytes < 0 ||
    artifacts.length > limits.maxArtifacts
  ) {
    throw new RangeError('Invalid workflow artifact reporting limits');
  }

  return Array.from({ length: artifacts.length }, (_, index) => {
    const artifact = artifacts[index];
    if (!Object.hasOwn(artifacts, index) || artifact === undefined || artifact === null) {
      throw new RangeError('Invalid workflow artifact metadata');
    }
    const { name, sizeInBytes } = artifact;
    if (
      typeof name !== 'string' ||
      name.length === 0 ||
      name.length > 255 ||
      !Number.isSafeInteger(sizeInBytes) ||
      sizeInBytes < 0 ||
      sizeInBytes > limits.maxSizeInBytes
    ) {
      throw new RangeError('Invalid workflow artifact metadata');
    }
    return { name, sizeInBytes };
  });
}
