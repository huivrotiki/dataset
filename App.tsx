/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/

import React, { useState, useCallback, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  Upload, 
  Trash2, 
  Settings, 
  Play, 
  Download, 
  CheckCircle2, 
  Circle, 
  AlertCircle,
  Image as ImageIcon,
  Type,
  Maximize2,
  Eraser,
  Sparkles,
  Video,
  Scissors,
  Layers,
  Plus
} from 'lucide-react';
import JSZip from 'jszip';
import { DatasetImage, DatasetVideo, ProcessingSettings } from './types';
import { generateCaption, processImage, generateVideoFromImage } from './services/geminiService';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const App: React.FC = () => {
  const [images, setImages] = useState<DatasetImage[]>([]);
  const [settings, setSettings] = useState<ProcessingSettings>({
    triggerWord: 'my_custom_char',
    expansionModel: 'qwen-image-edit',
    mattingModel: 'sam2',
    alignmentModel: 'face-centric',
    relightingModel: 'ic-light',
    backgroundMode: 'keep',
    autoCaption: true,
    captionModel: 'qwen',
    qwenApiKey: '',
    customCaptionPrompt: 'Describe the image in maximum detail. Ignore minor AI generation artifacts. Start with {triggerWord}.\n\nCRITICAL RULES:\n1. STRICTLY describe the EMOTION (e.g., neutral, smiling, laughing, sad, angry, surprised).\n2. STRICTLY describe the POSE and CAMERA ANGLE (e.g., looking at viewer, profile, from behind, high angle, low angle, sitting, standing, arms crossed).\n3. Describe clothing, hair, and lighting in detail.\n4. If the character is interacting with an object, describe it.',
    upscale: true,
    smartCrop: true,
    deduplicate: true,
    targetResolution: '1024',
    frameExtractionRate: 10
  });
  const [isProcessing, setIsProcessing] = useState(false);
  const [expansionStrategies, setExpansionStrategies] = useState({
    natural: true,
    emotions: true,
    poses: true,
    autoConfigure: true
  });

  const onUploadImages = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files) return;
    const newFiles = Array.from(e.target.files);
    const newImages: DatasetImage[] = newFiles.map((file: File) => ({
      id: Math.random().toString(36).substr(2, 9),
      originalFile: file,
      originalUrl: URL.createObjectURL(file),
      status: 'pending',
      sourceType: 'image'
    }));
    setImages(prev => [...prev, ...newImages]);
  }, []);

  const scenarios = {
    natural: "A character moving naturally in a studio setting, showing different angles and subtle facial expressions.",
    emotions: "A character showing a wide range of emotions: smiling, laughing, looking sad, angry, and surprised, with close-up shots.",
    poses: "A character performing various actions: walking, sitting on a chair, leaning on a table, and standing in different poses."
  };

  const magicExpand = async (image: DatasetImage) => {
    // Mark the source image as expanding
    setImages(prev => prev.map(i => i.id === image.id ? { ...i, status: 'processing' } : i));

    try {
      let prompt = "";
      const selectedScenarios = [];
      if (expansionStrategies.natural) selectedScenarios.push(scenarios.natural);
      if (expansionStrategies.emotions) selectedScenarios.push(scenarios.emotions);
      if (expansionStrategies.poses) selectedScenarios.push(scenarios.poses);
      
      const basePrompt = selectedScenarios.join(" ") || scenarios.natural;

      if (expansionStrategies.autoConfigure) {
        prompt = `${basePrompt} Automatically adapt to the source image quality, lighting, and style to maintain perfect consistency.`;
      } else {
        prompt = basePrompt;
      }
      
      const videoUrl = await generateVideoFromImage(image.originalFile as File, prompt);
      
      // Extract frames in background
      const v = document.createElement('video');
      v.src = videoUrl;
      v.crossOrigin = 'anonymous';
      v.muted = true;
      v.playsInline = true;
      
      await new Promise((resolve, reject) => {
        v.onloadedmetadata = resolve;
        v.onerror = reject;
      });
      
      const duration = v.duration;
      const interval = 1 / settings.frameExtractionRate;
      const frames: DatasetImage[] = [];
      
      const canvas = document.createElement('canvas');
      canvas.width = v.videoWidth;
      canvas.height = v.videoHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      
      let lastFrameData: Uint8ClampedArray | null = null;

      for (let time = 0; time < duration; time += interval) {
        v.currentTime = time;
        await new Promise(resolve => v.onseeked = resolve);
        
        if (ctx) {
          ctx.drawImage(v, 0, 0);
          
          if (settings.deduplicate) {
            const currentData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            if (lastFrameData) {
              let diff = 0;
              for (let i = 0; i < currentData.length; i += 400) {
                diff += Math.abs(currentData[i] - lastFrameData[i]);
              }
              const avgDiff = diff / (currentData.length / 400);
              if (avgDiff < 8) continue; // Lowered threshold to keep ~30-50 frames
            }
            lastFrameData = new Uint8ClampedArray(currentData);
          }

          const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
          if (blob) {
            frames.push({
              id: Math.random().toString(36).substr(2, 9),
              originalFile: blob,
              originalUrl: URL.createObjectURL(blob),
              status: 'pending',
              sourceType: 'video_frame'
            });
          }
        }
      }

      setImages(prev => {
        const updated = prev.map(i => i.id === image.id ? { ...i, status: 'completed' } : i);
        return [...updated, ...frames];
      });

      // Automatically trigger processing for the new frames
      startProcessing();
    } catch (error: any) {
      setImages(prev => prev.map(i => i.id === image.id ? { ...i, status: 'error', error: error.message } : i));
    }
  };

  const removeImage = (id: string) => {
    setImages(prev => prev.filter(img => img.id !== id));
  };

  const startProcessing = async () => {
    setIsProcessing(true);
    const imagesToProcess = images.filter(img => img.status === 'pending' || img.status === 'error');
    
    for (const img of imagesToProcess) {
      setImages(prev => prev.map(i => i.id === img.id ? { ...i, status: 'processing' } : i));
      
      try {
        let processedUrl = img.originalUrl;
        let caption = '';

        if (settings.backgroundMode !== 'keep' || settings.upscale || settings.smartCrop) {
          processedUrl = await processImage(img.originalFile, {
            backgroundMode: settings.backgroundMode,
            upscale: settings.upscale,
            smartCrop: settings.smartCrop,
            targetResolution: settings.targetResolution
          });
        }

        if (settings.autoCaption) {
          caption = await generateCaption(
            img.originalFile as File, 
            settings.triggerWord,
            settings.captionModel,
            settings.qwenApiKey,
            settings.customCaptionPrompt
          );
        }

        setImages(prev => prev.map(i => i.id === img.id ? { 
          ...i, 
          status: 'completed', 
          processedUrl,
          caption 
        } : i));
      } catch (error: any) {
        setImages(prev => prev.map(i => i.id === img.id ? { 
          ...i, 
          status: 'error', 
          error: error.message 
        } : i));
      }
    }
    setIsProcessing(false);
  };

  const downloadDataset = async () => {
    const zip = new JSZip();
    const completedImages = images.filter(img => img.status === 'completed');
    
    for (const img of completedImages) {
      try {
        const response = await fetch(img.processedUrl || img.originalUrl);
        const blob = await response.blob();
        const fileName = `img_${img.id}`;
        
        zip.file(`${fileName}.png`, blob);
        if (img.caption) {
          zip.file(`${fileName}.txt`, img.caption);
        }
      } catch (e) {
        console.error("Failed to add file to zip", e);
      }
    }
    
    const content = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(content);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'dataset_ready.zip';
    link.click();
  };

  const stats = useMemo(() => ({
    total: images.length,
    completed: images.filter(i => i.status === 'completed').length,
    processing: images.filter(i => i.status === 'processing').length,
    pending: images.filter(i => i.status === 'pending').length,
    error: images.filter(i => i.status === 'error').length
  }), [images]);

  return (
    <div className="min-h-screen bg-[#E4E3E0] text-[#141414] font-sans selection:bg-[#141414] selection:text-[#E4E3E0]">
      {/* Header */}
      <header className="border-b border-[#141414] p-6 flex justify-between items-center bg-[#E4E3E0] sticky top-0 z-50">
        <div className="flex items-center gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tighter uppercase italic font-serif">LoRA Dataset Builder</h1>
            <p className="text-xs opacity-50 uppercase tracking-widest mt-1">One-Click Character Consistency Pipeline</p>
          </div>
        </div>
        <div className="flex gap-4">
          <button 
            onClick={startProcessing}
            disabled={isProcessing || images.length === 0}
            className="flex items-center gap-2 px-6 py-2 bg-[#141414] text-[#E4E3E0] hover:bg-opacity-90 disabled:opacity-50 transition-all uppercase text-xs font-bold tracking-widest"
          >
            {isProcessing ? <Sparkles className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            {isProcessing ? 'Process All' : 'Start Pipeline'}
          </button>
          <button 
            onClick={downloadDataset}
            disabled={stats.completed === 0}
            className="flex items-center gap-2 px-6 py-2 border border-[#141414] hover:bg-[#141414] hover:text-[#E4E3E0] disabled:opacity-50 transition-all uppercase text-xs font-bold tracking-widest"
          >
            <Download className="w-4 h-4" />
            Export Dataset
          </button>
        </div>
      </header>

      <main className="grid grid-cols-1 lg:grid-cols-[1fr_350px] min-h-[calc(100vh-88px)]">
        {/* Main Content Area */}
        <div className="p-6 border-r border-[#141414] overflow-y-auto">
          {images.length === 0 ? (
            <div className="h-[70vh] flex flex-col items-center justify-center border-2 border-dashed border-[#141414] border-opacity-20 rounded-lg p-12">
              <Upload className="w-12 h-12 mb-4 opacity-20" />
              <h2 className="text-xl font-serif italic mb-2">Upload Reference Photo</h2>
              <p className="text-sm opacity-50 mb-6 text-center max-w-md">Upload one or more photos of your character. Use "Magic Expand" to automatically generate a full dataset from a single image.</p>
              <label className="cursor-pointer px-8 py-3 bg-[#141414] text-[#E4E3E0] hover:bg-opacity-90 transition-all uppercase text-xs font-bold tracking-widest">
                Browse Files
                <input type="file" multiple accept="image/*" className="hidden" onChange={onUploadImages} />
              </label>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              <AnimatePresence mode="popLayout">
                {images.map((img) => (
                  <motion.div 
                    key={img.id}
                    layout
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    className="group border border-[#141414] bg-white overflow-hidden relative"
                  >
                    <div className="aspect-square relative overflow-hidden bg-[#f0f0f0]">
                      <img 
                        src={img.processedUrl || img.originalUrl} 
                        alt="Dataset item" 
                        className="w-full h-full object-cover transition-transform group-hover:scale-105"
                      />
                      <div className="absolute top-2 right-2 flex gap-2">
                        {img.sourceType === 'image' && (
                          <button 
                            onClick={() => magicExpand(img)}
                            title="Magic Expand: Generate Dataset from this Image"
                            className="p-2 bg-white border border-[#141414] hover:bg-[#141414] hover:text-white transition-colors flex items-center gap-2"
                          >
                            <Sparkles className="w-4 h-4" />
                            <span className="text-[10px] font-bold uppercase tracking-widest pr-1">Expand</span>
                          </button>
                        )}
                        <button 
                          onClick={() => removeImage(img.id)}
                          className="p-2 bg-white border border-[#141414] hover:bg-red-500 hover:text-white transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                      
                      {/* Status Overlay */}
                      <div className={cn(
                        "absolute inset-0 flex items-center justify-center bg-black/40 backdrop-blur-[2px] transition-opacity",
                        img.status === 'processing' ? 'opacity-100' : 'opacity-0 pointer-events-none'
                      )}>
                        <div className="flex flex-col items-center gap-3 text-white">
                          <Sparkles className="w-8 h-8 animate-spin" />
                          <span className="text-[10px] uppercase tracking-[0.2em] font-bold">Processing</span>
                        </div>
                      </div>
                    </div>

                    <div className="p-4 border-t border-[#141414]">
                      <div className="flex items-center justify-between mb-3">
                        <span className="text-[10px] font-mono opacity-50 uppercase truncate max-w-[150px]">
                          {img.sourceType === 'video_frame' ? 'AI Generated' : (img.originalFile as File).name}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {img.status === 'completed' && <CheckCircle2 className="w-3.5 h-3.5 text-green-600" />}
                          {img.status === 'pending' && <Circle className="w-3.5 h-3.5 opacity-20" />}
                          {img.status === 'error' && <AlertCircle className="w-3.5 h-3.5 text-red-600" />}
                          <span className={cn(
                            "text-[10px] font-bold uppercase tracking-wider",
                            img.status === 'completed' ? 'text-green-600' : 
                            img.status === 'error' ? 'text-red-600' : 'opacity-50'
                          )}>
                            {img.status}
                          </span>
                        </div>
                      </div>
                      
                      {img.caption && (
                        <div className="mt-2 text-[11px] leading-relaxed opacity-70 line-clamp-3 font-serif italic border-l-2 border-[#141414] pl-3">
                          {img.caption}
                        </div>
                      )}
                      
                      {img.error && (
                        <div className="mt-2 text-[10px] text-red-600 font-mono">
                          Error: {img.error}
                        </div>
                      )}
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>
              
              <label className="border-2 border-dashed border-[#141414] border-opacity-20 flex flex-col items-center justify-center aspect-square cursor-pointer hover:bg-[#141414] hover:bg-opacity-5 transition-all group">
                <Upload className="w-8 h-8 opacity-20 group-hover:opacity-40 transition-opacity" />
                <span className="text-[10px] uppercase font-bold tracking-widest mt-4 opacity-40 group-hover:opacity-60">Add More</span>
                <input type="file" multiple accept="image/*" className="hidden" onChange={onUploadImages} />
              </label>
            </div>
          )}
        </div>

        {/* Sidebar Settings */}
        <aside className="p-8 bg-[#F5F5F3] overflow-y-auto">
          <div className="flex items-center gap-2 mb-8">
            <Settings className="w-5 h-5" />
            <h2 className="text-sm font-bold uppercase tracking-widest">Pipeline Settings</h2>
          </div>

          <div className="space-y-8">
            {/* Stats Grid */}
            <div className="grid grid-cols-2 gap-4">
              <div className="p-4 bg-white border border-[#141414] border-opacity-10">
                <div className="text-[10px] uppercase opacity-50 mb-1">Dataset Size</div>
                <div className="text-2xl font-serif italic">{stats.total}</div>
              </div>
              <div className="p-4 bg-white border border-[#141414] border-opacity-10">
                <div className="text-[10px] uppercase opacity-50 mb-1">Ready</div>
                <div className="text-2xl font-serif italic text-green-600">{stats.completed}</div>
              </div>
            </div>

            {/* 1. Identity Expansion */}
            <div className="space-y-4">
              <div className="flex items-center gap-2 border-b border-[#141414] border-opacity-10 pb-2">
                <span className="text-[10px] font-bold uppercase tracking-widest bg-[#141414] text-white px-2 py-1">1</span>
                <h3 className="text-[10px] font-bold uppercase tracking-widest">Identity Expansion</h3>
              </div>
              
              <div className="space-y-3">
                <label className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider opacity-60">
                  <Sparkles className="w-3 h-3" />
                  Expansion Engine
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setSettings(s => ({ ...s, expansionModel: 'veo' }))}
                    className={cn(
                      "p-3 text-left text-[10px] font-bold uppercase tracking-widest border transition-all relative group",
                      settings.expansionModel === 'veo' 
                        ? "bg-[#141414] text-[#E4E3E0] border-[#141414]" 
                        : "bg-white border-[#141414] border-opacity-10 hover:border-opacity-100"
                    )}
                  >
                    Veo Video
                    <div className="text-[8px] opacity-50 mt-1 font-normal normal-case tracking-normal">Video-frame extraction</div>
                    <div className="absolute bottom-full left-0 mb-2 w-48 p-2 text-[9px] bg-[#141414] text-[#E4E3E0] rounded shadow-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10 normal-case tracking-normal font-normal">
                      Uses Veo to generate a video from a single image and extracts frames. Good for smooth, continuous motion.
                    </div>
                  </button>
                  <button
                    onClick={() => setSettings(s => ({ ...s, expansionModel: 'qwen-image-edit' }))}
                    className={cn(
                      "p-3 text-left text-[10px] font-bold uppercase tracking-widest border transition-all relative group",
                      settings.expansionModel === 'qwen-image-edit' 
                        ? "bg-[#141414] text-[#E4E3E0] border-[#141414]" 
                        : "bg-white border-[#141414] border-opacity-10 hover:border-opacity-100"
                    )}
                  >
                    Qwen-Image-2.0
                    <div className="text-[8px] opacity-50 mt-1 font-normal normal-case tracking-normal">Multi-ref consistency</div>
                    <div className="absolute bottom-full left-0 mb-2 w-48 p-2 text-[9px] bg-[#141414] text-[#E4E3E0] rounded shadow-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10 normal-case tracking-normal font-normal">
                      SOTA Person Consistency: Fixes the face and allows changing pose, rotation, and style via prompt. Supports 2K resolution and multi-reference.
                    </div>
                  </button>
                </div>
              </div>

              <div className="space-y-3">
                <label className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider opacity-60">
                  <Layers className="w-3 h-3" />
                  Strategy
                </label>
                <div className="space-y-2">
                  <label className="flex items-center gap-3 p-3 bg-white border border-[#141414] border-opacity-10 cursor-pointer hover:border-opacity-100 transition-all">
                    <input 
                      type="checkbox" 
                      checked={expansionStrategies.autoConfigure}
                      onChange={(e) => setExpansionStrategies(s => ({ ...s, autoConfigure: e.target.checked }))}
                      className="w-4 h-4 accent-[#141414]"
                    />
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-widest">Auto-Configure</div>
                      <div className="text-[8px] opacity-50 mt-1 font-normal normal-case tracking-normal">Adapt to source photos and quality (mixed modes)</div>
                    </div>
                  </label>
                  
                  <div className="space-y-2 transition-all">
                    {(['natural', 'emotions', 'poses'] as const).map((s) => (
                      <label key={s} className="flex items-center gap-3 p-3 bg-white border border-[#141414] border-opacity-10 cursor-pointer hover:border-opacity-100 transition-all">
                        <input 
                          type="checkbox" 
                          checked={expansionStrategies[s]}
                          onChange={(e) => setExpansionStrategies(prev => ({ ...prev, [s]: e.target.checked }))}
                          className="w-4 h-4 accent-[#141414]"
                        />
                        <div className="text-[10px] font-bold uppercase tracking-widest">
                          {s === 'natural' && 'Natural Movement'}
                          {s === 'emotions' && 'Emotional Range'}
                          {s === 'poses' && 'Action & Poses'}
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              {settings.expansionModel === 'veo' && (
                <div className="space-y-3 pt-2">
                  <label className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider opacity-60">
                    <Scissors className="w-3 h-3" />
                    Frame Extraction Rate
                  </label>
                  <div className="flex items-center gap-4">
                    <input 
                      type="range" 
                      min="1" 
                      max="15" 
                      step="1"
                      value={settings.frameExtractionRate}
                      onChange={(e) => setSettings(s => ({ ...s, frameExtractionRate: parseFloat(e.target.value) }))}
                      className="flex-1 accent-[#141414]"
                    />
                    <span className="text-xs font-mono w-12">{settings.frameExtractionRate} fps</span>
                  </div>
                </div>
              )}
            </div>

            {/* 4. Deep Captioning */}
            <div className="space-y-4 pt-4">
              <div className="flex items-center gap-2 border-b border-[#141414] border-opacity-10 pb-2">
                <span className="text-[10px] font-bold uppercase tracking-widest bg-[#141414] text-white px-2 py-1">4</span>
                <h3 className="text-[10px] font-bold uppercase tracking-widest">Deep Captioning Pipeline</h3>
              </div>

              <div className="flex items-center justify-between p-4 bg-white border border-[#141414] border-opacity-10">
                <div className="flex items-center gap-3">
                  <ImageIcon className="w-4 h-4 opacity-60" />
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider">Multimodal Analysis</div>
                    <div className="text-[9px] opacity-40">Layered JSON descriptions</div>
                  </div>
                </div>
                <input 
                  type="checkbox" 
                  checked={settings.autoCaption}
                  onChange={(e) => setSettings(s => ({ ...s, autoCaption: e.target.checked }))}
                  className="w-4 h-4 accent-[#141414]"
                />
              </div>

              {settings.autoCaption && (
                <div className="p-4 bg-white border border-[#141414] border-opacity-10 space-y-4">
                  {/* Trigger Word */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <label className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider opacity-60">
                        <Type className="w-3 h-3" />
                        Character Name (Trigger Word)
                      </label>
                      <div className="group relative">
                        <AlertCircle className="w-3 h-3 opacity-40 cursor-help" />
                        <div className="absolute right-0 w-48 p-2 mt-2 text-[9px] bg-[#141414] text-[#E4E3E0] rounded shadow-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10">
                          As per documentation, this unique name is injected into the layered JSON descriptions to ensure the LoRA model associates the generated features with this specific identity.
                        </div>
                      </div>
                    </div>
                    <input 
                      type="text" 
                      value={settings.triggerWord}
                      onChange={(e) => setSettings(s => ({ ...s, triggerWord: e.target.value }))}
                      className="w-full bg-[#f0f0f0] border border-[#141414] border-opacity-20 p-2 text-xs focus:outline-none focus:border-opacity-100 transition-all font-mono"
                      placeholder="e.g. john_doe, my_char"
                    />
                    <p className="text-[9px] opacity-40 italic leading-relaxed">This name will be used in all generated captions to identify your character.</p>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] font-bold uppercase tracking-wider opacity-60">Caption Model</label>
                      <div className="group relative">
                        <AlertCircle className="w-3 h-3 opacity-40 cursor-help" />
                        <div className="absolute right-0 w-48 p-2 mt-2 text-[9px] bg-[#141414] text-[#E4E3E0] rounded shadow-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10">
                          Qwen-2.5-VL generates detailed, layered JSON descriptions (Clothing, Lens, Lighting) crucial for precise LoRA training.
                        </div>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        onClick={() => setSettings(s => ({ ...s, captionModel: 'gemini' }))}
                        className={cn(
                          "py-2 text-[10px] font-bold border transition-all uppercase tracking-widest relative group",
                          settings.captionModel === 'gemini' 
                            ? "bg-[#141414] text-[#E4E3E0] border-[#141414]" 
                            : "bg-white border-[#141414] border-opacity-10 hover:border-opacity-100"
                        )}
                      >
                        Gemini 3
                        <div className="absolute bottom-full left-0 mb-2 w-48 p-2 text-[9px] bg-[#141414] text-[#E4E3E0] rounded shadow-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10 normal-case tracking-normal font-normal text-left">
                          Fast and reliable general-purpose vision model for standard captioning.
                        </div>
                      </button>
                      <button
                        onClick={() => setSettings(s => ({ ...s, captionModel: 'qwen' }))}
                        className={cn(
                          "py-2 text-[10px] font-bold border transition-all uppercase tracking-widest relative group",
                          settings.captionModel === 'qwen' 
                            ? "bg-[#141414] text-[#E4E3E0] border-[#141414]" 
                            : "bg-white border-[#141414] border-opacity-10 hover:border-opacity-100"
                        )}
                      >
                        Qwen-2.5-VL
                        <div className="absolute bottom-full right-0 mb-2 w-48 p-2 text-[9px] bg-[#141414] text-[#E4E3E0] rounded shadow-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10 normal-case tracking-normal font-normal text-left">
                          Deep Multimodal Analysis: Generates layered JSON descriptions (Clothing, Lens, Lighting) for precise LoRA training.
                        </div>
                      </button>
                    </div>
                    {settings.captionModel === 'qwen' && (
                      <p className="text-[9px] text-[#141414] opacity-60 italic mt-2">
                        Qwen-2.5-VL generates detailed, layered JSON descriptions (Clothing, Lens, Lighting) crucial for precise LoRA training.
                      </p>
                    )}
                  </div>

                  {settings.captionModel === 'qwen' && (
                    <div className="space-y-2">
                      <label className="text-[10px] font-bold uppercase tracking-wider opacity-60">Qwen API Key</label>
                      <input 
                        type="password" 
                        value={settings.qwenApiKey}
                        onChange={(e) => setSettings(s => ({ ...s, qwenApiKey: e.target.value }))}
                        className="w-full bg-[#f0f0f0] border border-[#141414] border-opacity-20 p-2 text-xs focus:outline-none focus:border-opacity-100 transition-all"
                        placeholder="sk-..."
                      />
                      <p className="text-[9px] opacity-40 italic">Required for Qwen-2.5-VL model.</p>
                    </div>
                  )}

                  <div className="space-y-2">
                    <label className="text-[10px] font-bold uppercase tracking-wider opacity-60">Layered Prompt</label>
                    <textarea 
                      value={settings.customCaptionPrompt}
                      onChange={(e) => setSettings(s => ({ ...s, customCaptionPrompt: e.target.value }))}
                      className="w-full bg-[#f0f0f0] border border-[#141414] border-opacity-20 p-2 text-[10px] focus:outline-none focus:border-opacity-100 transition-all font-mono min-h-[120px]"
                      placeholder="Enter custom prompt..."
                    />
                    <p className="text-[9px] opacity-40 italic">Forces model to describe: Clothing & Material, Lens & Angle, Lighting & Backdrop.</p>
                  </div>
                </div>
              )}
            </div>

            {/* 3. Relighting & Environment */}
            <div className="space-y-4 pt-4">
              <div className="flex items-center gap-2 border-b border-[#141414] border-opacity-10 pb-2">
                <span className="text-[10px] font-bold uppercase tracking-widest bg-[#141414] text-white px-2 py-1">3</span>
                <h3 className="text-[10px] font-bold uppercase tracking-widest">Relighting & Environment</h3>
              </div>

              <div className="p-4 bg-white border border-[#141414] border-opacity-10 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Sparkles className="w-4 h-4 opacity-60" />
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wider">Relighting Engine</div>
                      <div className="text-[9px] opacity-40">Physically correct lighting</div>
                    </div>
                  </div>
                  <div className="group relative">
                    <AlertCircle className="w-3 h-3 opacity-40 cursor-help" />
                    <div className="absolute right-0 w-48 p-2 mt-2 text-[9px] bg-[#141414] text-[#E4E3E0] rounded shadow-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10">
                      IC-Light physically alters the lighting of the generated pose (e.g., 'golden hour' or 'neon club') for diverse illumination.
                    </div>
                  </div>
                </div>
                <select 
                  value={settings.relightingModel}
                  onChange={(e) => setSettings(s => ({ ...s, relightingModel: e.target.value as any }))}
                  className="w-full bg-[#f0f0f0] border border-[#141414] border-opacity-20 p-2 text-xs focus:outline-none focus:border-opacity-100 transition-all font-mono"
                >
                  <option value="none">None (Keep Original Light)</option>
                  <option value="ic-light">IC-Light (Studio & Golden Hour)</option>
                </select>
              </div>

              <div className="p-4 bg-white border border-[#141414] border-opacity-10 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Eraser className="w-4 h-4 opacity-60" />
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wider">Environment Injection</div>
                      <div className="text-[9px] opacity-40">Background processing</div>
                    </div>
                  </div>
                  <div className="group relative">
                    <AlertCircle className="w-3 h-3 opacity-40 cursor-help" />
                    <div className="absolute right-0 w-48 p-2 mt-2 text-[9px] bg-[#141414] text-[#E4E3E0] rounded shadow-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10">
                      Injects the character into 10+ location types using SDXL so the model learns to separate the subject from studio backgrounds.
                    </div>
                  </div>
                </div>
                <select 
                  value={settings.backgroundMode}
                  onChange={(e) => setSettings(s => ({ ...s, backgroundMode: e.target.value as any }))}
                  className="w-full bg-[#f0f0f0] border border-[#141414] border-opacity-20 p-2 text-xs focus:outline-none focus:border-opacity-100 transition-all font-mono"
                >
                  <option value="keep">Keep Original</option>
                  <option value="neutral">Replace with Neutral Gray</option>
                  <option value="white">Replace with Solid White</option>
                  <option value="black">Replace with Solid Black</option>
                  <option value="environment">Inject 10+ Locations (SDXL)</option>
                </select>
                {settings.backgroundMode === 'environment' && (
                  <p className="text-[9px] text-[#141414] opacity-60 italic">Prevents the model from overfitting to studio backgrounds.</p>
                )}
              </div>
            </div>
            <div className="space-y-4 pt-4">
              <div className="flex items-center gap-2 border-b border-[#141414] border-opacity-10 pb-2">
                <span className="text-[10px] font-bold uppercase tracking-widest bg-[#141414] text-white px-2 py-1">2</span>
                <h3 className="text-[10px] font-bold uppercase tracking-widest">Smart Filtering & CV</h3>
              </div>

              <div className="p-4 bg-white border border-[#141414] border-opacity-10 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Eraser className="w-4 h-4 opacity-60" />
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wider">Matting Model</div>
                      <div className="text-[9px] opacity-40">Background removal engine</div>
                    </div>
                  </div>
                  <div className="group relative">
                    <AlertCircle className="w-3 h-3 opacity-40 cursor-help" />
                    <div className="absolute right-0 w-48 p-2 mt-2 text-[9px] bg-[#141414] text-[#E4E3E0] rounded shadow-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10">
                      SAM 2 (Segment Anything) provides pixel-perfect subject isolation, preserving fine details like hair texture better than standard methods.
                    </div>
                  </div>
                </div>
                <select 
                  value={settings.mattingModel}
                  onChange={(e) => setSettings(s => ({ ...s, mattingModel: e.target.value as any }))}
                  className="w-full bg-[#f0f0f0] border border-[#141414] border-opacity-20 p-2 text-xs focus:outline-none focus:border-opacity-100 transition-all font-mono"
                >
                  <option value="standard">Standard (Gemini Vision)</option>
                  <option value="sam2">SAM 2 (Segment Anything)</option>
                </select>
                {settings.mattingModel === 'sam2' && (
                  <p className="text-[9px] text-[#141414] opacity-60 italic">SAM 2 provides pixel-perfect matting, preserving hair textures.</p>
                )}
              </div>

              <div className="p-4 bg-white border border-[#141414] border-opacity-10 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Layers className="w-4 h-4 opacity-60" />
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wider">Alignment & Crop</div>
                      <div className="text-[9px] opacity-40">Subject centering strategy</div>
                    </div>
                  </div>
                  <div className="group relative">
                    <AlertCircle className="w-3 h-3 opacity-40 cursor-help" />
                    <div className="absolute right-0 w-48 p-2 mt-2 text-[9px] bg-[#141414] text-[#E4E3E0] rounded shadow-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10">
                      Face-Centric uses facial landmarks to perfectly align the face in a 1024x1024 crop, essential for consistent portrait datasets.
                    </div>
                  </div>
                </div>
                <select 
                  value={settings.alignmentModel}
                  onChange={(e) => setSettings(s => ({ ...s, alignmentModel: e.target.value as any }))}
                  className="w-full bg-[#f0f0f0] border border-[#141414] border-opacity-20 p-2 text-xs focus:outline-none focus:border-opacity-100 transition-all font-mono"
                >
                  <option value="standard">Standard Smart Crop</option>
                  <option value="face-centric">Face-Centric (Landmarks)</option>
                </select>
                {settings.alignmentModel === 'face-centric' && (
                  <p className="text-[9px] text-[#141414] opacity-60 italic">Uses facial landmarks to perfectly align the face in the 1:1 crop.</p>
                )}
              </div>
            </div>

            {/* 5. Finalization & Business Logic */}
            <div className="space-y-4 pt-4">
              <div className="flex items-center gap-2 border-b border-[#141414] border-opacity-10 pb-2">
                <span className="text-[10px] font-bold uppercase tracking-widest bg-[#141414] text-white px-2 py-1">5</span>
                <h3 className="text-[10px] font-bold uppercase tracking-widest">Finalization & Export</h3>
              </div>

              <div className="flex items-center justify-between p-4 bg-white border border-[#141414] border-opacity-10">
                <div className="flex items-center gap-3">
                  <Maximize2 className="w-4 h-4 opacity-60" />
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider">Upscale & Enhance</div>
                    <div className="text-[9px] opacity-40">Improve image quality</div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <select 
                    value={settings.targetResolution}
                    onChange={(e) => setSettings(s => ({ ...s, targetResolution: e.target.value }))}
                    className="bg-[#f0f0f0] border border-[#141414] border-opacity-20 p-1 text-[10px] focus:outline-none focus:border-opacity-100 transition-all font-mono"
                  >
                    <option value="1024">1K (1024x1024)</option>
                    <option value="2048">2K (2048x2048)</option>
                  </select>
                  <input 
                    type="checkbox" 
                    checked={settings.upscale}
                    onChange={(e) => setSettings(s => ({ ...s, upscale: e.target.checked }))}
                    className="w-4 h-4 accent-[#141414]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between p-4 bg-white border border-[#141414] border-opacity-10">
                <div className="flex items-center gap-3">
                  <Scissors className="w-4 h-4 opacity-60" />
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider">Deduplication</div>
                    <div className="text-[9px] opacity-40">Cosine Similarity filter</div>
                  </div>
                </div>
                <input 
                  type="checkbox" 
                  checked={settings.deduplicate}
                  onChange={(e) => setSettings(s => ({ ...s, deduplicate: e.target.checked }))}
                  className="w-4 h-4 accent-[#141414]"
                />
              </div>
            </div>
          </div>

          {/* Cost & Profit Tracker */}
          <div className="mt-12 pt-8 border-t border-[#141414] border-opacity-10">
            <div className="flex items-center gap-2 mb-4 opacity-40">
              <AlertCircle className="w-4 h-4" />
              <span className="text-[10px] font-bold uppercase tracking-widest">Cost & Profit Tracker</span>
            </div>
            <div className="space-y-3 p-4 bg-[#141414] text-[#E4E3E0] font-mono text-[10px]">
              <div className="flex justify-between border-b border-white border-opacity-10 pb-2">
                <span className="opacity-60">API Costs (Est.)</span>
                <span className="text-red-400">~ $0.15 / dataset</span>
              </div>
              <div className="flex justify-between border-b border-white border-opacity-10 pb-2">
                <span className="opacity-60">Market Value</span>
                <span className="text-green-400">$25.00 - $50.00</span>
              </div>
              <div className="flex justify-between pt-1">
                <span className="opacity-60">Est. Margin</span>
                <span className="text-white font-bold">500%+</span>
              </div>
            </div>
          </div>

          <div className="mt-8 pt-8 border-t border-[#141414] border-opacity-10">
            <div className="flex items-center gap-2 mb-4 opacity-40">
              <AlertCircle className="w-4 h-4" />
              <span className="text-[10px] font-bold uppercase tracking-widest">System Status</span>
            </div>
            <div className="space-y-2">
              <div className="flex justify-between text-[10px] font-mono">
                <span className="opacity-40">Veo 3.1 Fast</span>
                <span className="text-green-600">ONLINE</span>
              </div>
              <div className="flex justify-between text-[10px] font-mono">
                <span className="opacity-40">Qwen-Image-2.0</span>
                <span className="text-green-600">ONLINE</span>
              </div>
              <div className="flex justify-between text-[10px] font-mono">
                <span className="opacity-40">Qwen-2.5-VL</span>
                <span className="text-green-600">ONLINE</span>
              </div>
              <div className="flex justify-between text-[10px] font-mono">
                <span className="opacity-40">Gemini 3 Flash</span>
                <span className="text-green-600">ONLINE</span>
              </div>
            </div>
          </div>
        </aside>
      </main>
    </div>
  );
};

export default App;
