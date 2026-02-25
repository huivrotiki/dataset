/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/

export interface DatasetImage {
  id: string;
  originalFile: File | Blob;
  originalUrl: string;
  processedUrl?: string;
  caption?: string;
  status: 'pending' | 'processing' | 'completed' | 'error';
  error?: string;
  sourceType: 'image' | 'video_frame' | 'qwen_generated';
}

export interface DatasetVideo {
  id: string;
  file?: File;
  url: string;
  status: 'pending' | 'generating' | 'extracting' | 'completed' | 'error';
  error?: string;
}

export interface ProcessingSettings {
  triggerWord: string;
  
  // 1. Identity Expansion
  expansionModel: 'veo' | 'qwen-image-edit';
  
  // 2. Smart Filtering & CV
  mattingModel: 'standard' | 'sam2';
  alignmentModel: 'standard' | 'face-centric';
  
  // 3. Relighting & Environment
  relightingModel: 'none' | 'ic-light';
  backgroundMode: 'keep' | 'neutral' | 'white' | 'black' | 'environment';
  
  // 4. Captioning
  autoCaption: boolean;
  captionModel: 'gemini' | 'qwen';
  qwenApiKey: string;
  customCaptionPrompt: string;
  
  // General
  upscale: boolean;
  smartCrop: boolean;
  deduplicate: boolean;
  targetResolution: '512' | '768' | '1024' | '2048';
  frameExtractionRate: number; // frames per second
}
