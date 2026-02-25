/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/

import { GoogleGenAI, GenerateContentResponse, Modality } from "@google/genai";

const fileToPart = async (file: File) => {
    const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = error => reject(error);
    });
    const { mimeType, data } = dataUrlToParts(dataUrl);
    return { inlineData: { mimeType, data } };
};

const dataUrlToParts = (dataUrl: string) => {
    const arr = dataUrl.split(',');
    if (arr.length < 2) throw new Error("Invalid data URL");
    const mimeMatch = arr[0].match(/:(.*?);/);
    if (!mimeMatch || !mimeMatch[1]) throw new Error("Could not parse MIME type from data URL");
    return { mimeType: mimeMatch[1], data: arr[1] };
}

const handleImageResponse = (response: GenerateContentResponse): string => {
    for (const candidate of response.candidates ?? []) {
        const imagePart = candidate.content?.parts?.find(part => part.inlineData);
        if (imagePart?.inlineData) {
            const { mimeType, data } = imagePart.inlineData;
            return `data:${mimeType};base64,${data}`;
        }
    }
    throw new Error("No image returned from the model.");
};

export const generateCaption = async (imageFile: File, triggerWord: string, model: 'gemini' | 'qwen' = 'gemini', qwenApiKey?: string, customPromptTemplate?: string): Promise<string> => {
    const defaultPrompt = `Describe the image in maximum detail. Ignore minor AI generation artifacts. Start with ${triggerWord}.
        
        CRITICAL RULES:
        1. STRICTLY describe the EMOTION (e.g., neutral, smiling, laughing, sad, angry, surprised).
        2. STRICTLY describe the POSE and CAMERA ANGLE (e.g., looking at viewer, profile, from behind, high angle, low angle, sitting, standing, arms crossed).
        3. Describe clothing, hair, and lighting in detail.
        4. If the character is interacting with an object, describe it (e.g., holding a phone, leaning on a table).
        
        If you do not describe the emotion/pose, the model will "bake" it into the character's identity. Be precise.`;

    const prompt = customPromptTemplate 
        ? customPromptTemplate.replace(/\{triggerWord\}/g, triggerWord)
        : defaultPrompt;

    if (model === 'qwen') {
        if (!qwenApiKey) throw new Error("Qwen API key is required");
        
        const base64Image = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(imageFile);
        });

        const response = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${qwenApiKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                model: 'qwen-vl-plus',
                messages: [
                    {
                        role: 'user',
                        content: [
                            { type: 'text', text: prompt },
                            { type: 'image_url', image_url: { url: base64Image } }
                        ]
                    }
                ]
            })
        });

        if (!response.ok) {
            const error = await response.json();
            throw new Error(error.error?.message || 'Failed to generate caption with Qwen');
        }

        const data = await response.json();
        return data.choices[0].message.content || "";
    }

    // Fallback to Gemini
    const ai = new GoogleGenAI({ apiKey: process.env.API_KEY! });
    const imagePart = await fileToPart(imageFile);
    
    const response = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: { parts: [imagePart, { text: prompt }] },
    });
    
    return response.text || "";
};

export const processImage = async (
    imageFile: File | Blob, 
    settings: { backgroundMode: 'keep' | 'neutral' | 'white' | 'black'; upscale: boolean; smartCrop: boolean; targetResolution: string }
): Promise<string> => {
    const ai = new GoogleGenAI({ apiKey: process.env.API_KEY! });
    const imagePart = await fileToPart(imageFile as File);
    
    let prompt = "Process this image for a high-quality machine learning dataset. ";
    if (settings.backgroundMode === 'neutral') {
        prompt += "Remove the background and replace it with a solid neutral gray (#f0f0f0). ";
    } else if (settings.backgroundMode === 'white') {
        prompt += "Remove the background and replace it with a solid pure white (#ffffff). ";
    } else if (settings.backgroundMode === 'black') {
        prompt += "Remove the background and replace it with a solid pure black (#000000). ";
    } else {
        prompt += "Keep the original background exactly as it is. ";
    }
    
    if (settings.upscale) {
        prompt += "Enhance the details, sharpen the features, and ensure the output is high-resolution and photorealistic. ";
    }
    if (settings.smartCrop) {
        prompt += "Center the subject (person/character) and crop the image to a perfect 1:1 square aspect ratio, focusing on the main features. ";
    }
    prompt += "Preserve the person's identity and features perfectly. Return ONLY the processed image.";

    const response = await ai.models.generateContent({
        model: "gemini-2.5-flash-image",
        contents: { parts: [imagePart, { text: prompt }] },
        config: {
            responseModalities: [Modality.IMAGE],
        },
    });
    
    return handleImageResponse(response);
};

export const generateVideoFromImage = async (imageFile: File, prompt: string): Promise<string> => {
    const ai = new GoogleGenAI({ apiKey: process.env.API_KEY! });
    const imagePart = await fileToPart(imageFile);
    
    let operation = await ai.models.generateVideos({
        model: 'veo-3.1-fast-generate-preview',
        prompt: prompt || 'A character moving naturally in a studio setting, showing different angles.',
        image: {
            imageBytes: imagePart.inlineData.data,
            mimeType: imagePart.inlineData.mimeType,
        },
        config: {
            numberOfVideos: 1,
            resolution: '720p',
            aspectRatio: '16:9'
        }
    });

    while (!operation.done) {
        await new Promise(resolve => setTimeout(resolve, 5000));
        operation = await ai.operations.getVideosOperation({ operation: operation });
    }

    const downloadLink = operation.response?.generatedVideos?.[0]?.video?.uri;
    if (!downloadLink) throw new Error("Video generation failed - no URI returned");

    const response = await fetch(downloadLink, {
        method: 'GET',
        headers: {
            'x-goog-api-key': process.env.API_KEY!,
        },
    });
    
    const blob = await response.blob();
    return URL.createObjectURL(blob);
};
