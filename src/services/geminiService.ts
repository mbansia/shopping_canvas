import { Product, AssistantResponse } from '@/types';

/**
 * A helper function to call our backend proxy for Gemini AI calls.
 * This centralizes communication with our secure serverless function.
 * @param payload The data to send to the Gemini model.
 * @returns The parsed JSON response from the AI.
 */
async function generateContentProxy(payload: { model: string, contents: string, config: any }): Promise<any> {
  const response = await fetch('/api/generate-content', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    let errorMessage = `AI service request failed with status: ${response.status}.`;
    try {
      // Errors from our proxy will be in JSON format
      const errorData = await response.json();
      if (errorData.error) {
        errorMessage = errorData.error;
      }
    } catch (e) {
      console.error("Could not parse JSON error from AI proxy response.");
    }
    console.error('AI Proxy Error:', errorMessage);
    throw new Error(errorMessage);
  }
  
  if (!response.body) {
      throw new Error("The response from the AI service was empty.");
  }

  // Handle the streaming response from the server
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let fullText = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    fullText += decoder.decode(value, { stream: true });
  }
  
  // At this point, fullText is the complete JSON string streamed from the server.
  try {
    return JSON.parse(fullText);
  } catch (e) {
      console.error("Failed to parse the final streamed JSON from AI service:", fullText);
      throw new Error("Received an invalid response from the AI assistant.");
  }
}


/**
 * Analyzes the user's query to determine if a search can be performed
 * or if more information is needed.
 */
async function analyzeQuery(query: string): Promise<{ status: 'ready' | 'more_info_needed', product?: string, locationName?: string, gl?: string, question?: string }> {
  const model = 'gemini-2.5-flash';
  const prompt = `You are a helpful shopping assistant. Your goal is to get enough information to perform a Google Shopping search via the SerpApi.
  Analyze the user's request: "${query}".
  To search, you need a product, a valid country code ('gl' parameter), and a canonical location name for SerpApi.

  - From the user's request, extract the product they are looking for.
  - Identify the location. From this location, determine the two-letter ISO country code for the 'gl' parameter.
  - You MUST also generate a canonical 'locationName'. This name needs to be a real, searchable location on Google Maps.
  - If the user provides a country (e.g., "UAE", "UK", "USA"), you MUST convert it to a major city within that country for the 'locationName' (e.g., "Dubai, United Arab Emirates", "London, United Kingdom", "New York, USA").
  - If the user provides a city, use that city and append the country (e.g., "Paris" becomes "Paris, France").
  - If you have all three pieces of information, respond with a JSON object: {"status": "ready", "product": "...", "locationName": "...", "gl": "..."}.
  - If the location is missing, respond with: {"status": "more_info_needed", "question": "Sounds good! Which city or country are you shopping in?"}.
  - If the product is missing, ask for it.
  
  Examples:
  - User says: "iPhone 15 in Dubai" -> {"status": "ready", "product": "iPhone 15", "locationName": "Dubai, United Arab Emirates", "gl": "ae"}
  - User says: "Running shoes in London" -> {"status": "ready", "product": "Running shoes", "locationName": "London, United Kingdom", "gl": "uk"}
  - User says: "PS5 in the UAE" -> {"status": "ready", "product": "PS5", "locationName": "Dubai, United Arab Emirates", "gl": "ae"}
  - User says: "a new laptop" -> {"status": "more_info_needed", "question": "I can help with that! Which city or country are you shopping in?"}`;

  const response = await generateContentProxy({
    model,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          status: { type: "STRING", enum: ['ready', 'more_info_needed'] },
          product: { type: "STRING" },
          locationName: { type: "STRING" },
          gl: { type: "STRING", description: 'The two-letter ISO country code for the location, e.g., "ae" for UAE.' },
          question: { type: "STRING" },
        },
        required: ['status'],
      },
    },
  });

  return response;
}

/**
 * Fetches shopping results from our backend proxy.
 */
async function searchShoppingDeals(product: string, locationName: string, gl: string, signal?: AbortSignal): Promise<any> {
    const proxyUrl = `/api/shopping-search?product=${encodeURIComponent(product)}&locationName=${encodeURIComponent(locationName)}&gl=${gl}`;
    
    try {
        console.log(`[geminiService] Fetching via proxy for: "${product}" in "${locationName}" (gl=${gl})`);
        console.log(`[geminiService] Full proxy URL: ${proxyUrl}`);
        const response = await fetch(proxyUrl, { signal });

        if (!response.ok) {
            if (response.status === 404) {
                // This specific error suggests the serverless function is not running or available.
                throw new Error("The shopping search service is not available. If you're developing locally, please ensure the backend API server is running.");
            }
             // For other non-ok statuses (500, 400, 504 etc.), we try to parse a JSON error from our proxy.
            let errorMessage = `Shopping service request failed with status: ${response.status}.`;
            try {
                const errorData = await response.json();
                if (errorData.error) {
                    // Use the specific error message from the serverless function.
                    errorMessage = errorData.error; 
                }
            } catch (e) {
                // The response was not JSON, use the generic status message.
                console.error("Could not parse JSON error from proxy response.");
            }
            console.error('Proxy Error:', errorMessage);
            throw new Error(errorMessage);
        }
        
        const data = await response.json();

        if (data.error) {
            console.error('SerpApi Error (via proxy):', data.error);
            throw new Error(data.error);
        }

        return data.shopping_results || [];
    } catch (error) {
        if (error instanceof Error) {
            // Re-throw AbortError to be handled by the cancellation flow
            if (error.name === 'AbortError') {
                throw error;
            }
            // If it's an error we've already crafted and thrown from the `!response.ok` block, just re-throw it.
            if (error.message.includes("service is not available") || error.message.includes("Shopping service request failed")) {
                throw error;
            }
            
            // For other fetch errors (e.g. network error), we create a new error that wraps the original for better debugging.
            console.error(`[geminiService] Network-level error fetching from backend proxy:`, error);
            throw new Error(`Could not connect to the shopping service. Please check your network and try again. (Details: ${error.message})`);
        }
        // Catch any other unexpected errors
        console.error("[geminiService] An unexpected error occurred in searchShoppingDeals:", error);
        throw new Error("Failed to fetch shopping results due to an unexpected error.");
    }
}


/**
 * Uses Gemini to structure raw shopping data into the app's Product format
 * and generate helpful insights.
 */
async function structureShoppingData(shoppingResults: any[], query: string): Promise<{ products: Product[], insights: string[] }> {
    if (shoppingResults.length === 0) {
        return { products: [], insights: ["I couldn't find any deals for that search. Maybe try a different product or location?"] };
    }
  
  const model = 'gemini-2.5-flash';
  const prompt = `You are a data processing expert and a helpful shopping assistant. Based on the following Google Shopping JSON data for the query "${query}", extract and structure it into an array of products and provide helpful insights for the user.
  
  Instructions:
  1.  The final output must be a single JSON object with two keys: "products" (an array) and "insights" (an array of strings).
  2.  Each object in the "products" array MUST strictly follow the provided schema.
  3.  For 'opportunityScore', make a reasonable estimation. If a price seems low compared to others, use 'Great Deal'.
  4.  For 'cashback', estimate a small percentage (1-3%) of the price.
  5.  For logo URLs ('bestRetailerLogoUrl' and 'retailerLogoUrl'), use the provided thumbnail or construct a URL using 'https://logo.clearbit.com/DOMAIN' if a domain is available from the source link.
  6.  'bestPrice', 'fastestDelivery', 'bestRetailerName', etc., should be derived from the main product entry. 'bestPrice' should be the extracted_price if available, otherwise price.
  7.  The 'offers' array should contain the main offer and any secondary offers if available.
  8.  Generate a unique ID for each product using a random string.
  9.  The 'insights' array should contain 3-5 short, helpful, and varied messages for the user, relevant to their query and the results. Examples of insights to generate:
      - A summary of the findings: "Found great deals on the ${query}, with the best price at [Store X]!"
      - A suggested query tweak: "Try searching for 'refurbished ${query}' for more savings."
      - Contextual intelligence: "A new version of this product was recently announced, which might lead to price drops."
      - A clarifying question: "Are you interested in any specific color or storage size?"
  10. VERY IMPORTANT: Your entire response must be ONLY the JSON object, with no surrounding text or markdown.

  Shopping Data:
  ${JSON.stringify(shoppingResults.slice(0, 10), null, 2)}
  `;

    const offerSchema = {
        type: "OBJECT",
        properties: {
            retailer: { type: "STRING" }, retailerLogoUrl: { type: "STRING" }, price: { type: "NUMBER" },
            deliveryTime: { type: "STRING" }, affiliateLink: { type: "STRING" }, stockStatus: { type: "STRING" },
        },
    };
    const productSchema = {
        type: "OBJECT",
        properties: {
            id: { type: "STRING" }, name: { type: "STRING" }, imageUrl: { type: "STRING" },
            opportunityScore: { type: "STRING", enum: ['Great Deal', 'Limited Stock', 'Price Drop'] },
            bestPrice: { type: "NUMBER" }, fastestDelivery: { type: "STRING" },
            bestRetailerName: { type: "STRING" }, bestRetailerLogoUrl: { type: "STRING" },
            cashback: { type: "NUMBER" }, offers: { type: "ARRAY", items: offerSchema },
        },
    };

  const response = await generateContentProxy({
    model,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          products: { type: "ARRAY", items: productSchema },
          insights: { 
              type: "ARRAY", 
              items: { type: "STRING" },
              description: "An array of 3-5 helpful and varied insight messages for the user." 
            },
        },
        required: ['products', 'insights'],
      },
    },
  });

  return response;
}

export const fetchProductDeals = async (
    query: string, 
    signal: AbortSignal | undefined, 
    onStatusUpdate: (message: string) => void
): Promise<AssistantResponse> => {
  // Step 1: Have conversation with user to form a meaningful search
  onStatusUpdate('Analyzing your request...');
  const analysis = await analyzeQuery(query);

  if (analysis.status === 'more_info_needed') {
    return { followUpQuestion: analysis.question };
  }

  if (analysis.status === 'ready' && analysis.product && analysis.locationName && analysis.gl) {
    // Step 2: Search using our secure backend proxy
    onStatusUpdate(`Searching for deals on "${analysis.product}" in ${analysis.locationName}...`);
    const shoppingResults = await searchShoppingDeals(analysis.product, analysis.locationName, analysis.gl, signal);

    // Step 3: Use Gemini to clean and structure the data
    onStatusUpdate('Found deals! Organizing them for you...');
    const { products, insights } = await structureShoppingData(shoppingResults, analysis.product);
    return { products, insights };
  }

  // Fallback if analysis is inconclusive
  return { followUpQuestion: "I'm not sure what to search for. Could you be more specific?" };
};
