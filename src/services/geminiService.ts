

import { Product, AssistantResponse } from '@/types';

/**
 * A helper function to call our backend proxy for Gemini AI calls.
 * This centralizes communication with our secure serverless function.
 * @param payload The data to send to the Gemini model.
 * @param requestId A unique ID for tracing this request.
 * @returns The parsed JSON response from the AI.
 */
async function generateContentProxy(payload: { model: string, contents: string, config: any }, requestId: string): Promise<any> {
  console.log(`[${requestId}] generateContentProxy: Calling /api/generate-content for model ${payload.model}.`);
  const response = await fetch('/api/generate-content', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': requestId, // Add request ID header
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    let errorMessage = `AI service request failed with status: ${response.status}.`;
    try {
      const errorData = await response.json();
      if (errorData.error) {
        errorMessage = errorData.error;
      }
    } catch (e) {
      console.error(`[${requestId}] Could not parse JSON error from AI proxy response.`);
    }
    console.error(`[${requestId}] AI Proxy Error:`, errorMessage);
    throw new Error(errorMessage);
  }
  
  const data = await response.json();
  if (data.error) {
      console.error(`[${requestId}] AI Proxy received error from backend:`, data.error);
      throw new Error(data.error);
  }
  
  console.log(`[${requestId}] generateContentProxy: Successfully received and parsed response.`);
  // The proxy returns the 'text' part of the Gemini response, which is a JSON string.
  return JSON.parse(data.text);
}


/**
 * Analyzes the user's query to determine if a search can be performed
 * or if more information is needed.
 */
async function analyzeQuery(query: string, requestId: string): Promise<{ status: 'ready' | 'more_info_needed', product?: string, locationName?: string, gl?: string, question?: string }> {
  const model = 'gemini-2.5-flash';
  const prompt = `You are a helpful shopping assistant. Your goal is to get enough information to search Google Shopping.
  Analyze the user's request: "${query}".
  To search, you need a product and a country code ('gl' parameter for Google).
  - If the user provides a product and a location (like a city or country), determine the two-letter ISO country code for that location.
  - If you have both the product and the country code, respond with a JSON object: {"status": "ready", "product": "...", "locationName": "...", "gl": "..."}. 'locationName' should be the location the user mentioned.
  - If the location is missing, respond with: {"status": "more_info_needed", "question": "Sounds good! Which city or country are you shopping in?"}.
  - If the product is missing, ask for it.
  
  Examples:
  - User says: "iPhone 15 in Dubai" -> {"status": "ready", "product": "iPhone 15", "locationName": "Dubai", "gl": "ae"}
  - User says: "Running shoes in London" -> {"status": "ready", "product": "Running shoes", "locationName": "London", "gl": "uk"}
  - User says: "a new laptop" -> {"status": "more_info_needed", "question": "I can help with that! Which city or country are you shopping in?"}`;

  console.log(`[${requestId}] analyzeQuery: Sending query for analysis.`);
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
  }, requestId);

  console.log(`[${requestId}] analyzeQuery: Analysis complete. Status: ${response.status}`);
  return response;
}

/**
 * Fetches shopping results from our backend proxy.
 */
async function searchShoppingDeals(product: string, locationName: string, gl: string, requestId: string, signal?: AbortSignal): Promise<any> {
    const proxyUrl = `/api/shopping-search?product=${encodeURIComponent(product)}&locationName=${encodeURIComponent(locationName)}&gl=${gl}`;
    
    try {
        console.log(`[${requestId}] searchShoppingDeals: Fetching via proxy for: "${product}" in "${locationName}" (gl=${gl})`);
        const response = await fetch(proxyUrl, { 
            signal,
            headers: { 'X-Request-Id': requestId } // Add request ID header
        });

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
                console.error(`[${requestId}] Could not parse JSON error from proxy response.`);
            }
            console.error(`[${requestId}] Proxy Error:`, errorMessage);
            throw new Error(errorMessage);
        }
        
        const data = await response.json();

        if (data.error) {
            console.error(`[${requestId}] SerpApi Error (via proxy):`, data.error);
            throw new Error(data.error);
        }
        
        console.log(`[${requestId}] searchShoppingDeals: Successfully received shopping results.`);
        return data.shopping_results || [];
    } catch (error) {
        if (error instanceof Error) {
            // Re-throw AbortError to be handled by the cancellation flow
            if (error.name === 'AbortError') {
                throw error;
            }
            // For other fetch errors (e.g. network error, dev server not running),
            // we re-throw with a more user-friendly message.
            console.error(`[${requestId}] Error fetching from backend proxy: ${error.message}`);
            // Check if the message is one we set for 404s
            if (error.message.includes("The shopping search service is not available")) {
                 throw error;
            }
            // Throw the improved error message from the proxy or a connection error.
            if(error.message.includes("Shopping service request failed") || error.message.includes("took too long to respond")) {
                throw error;
            }
            throw new Error(`Could not connect to the shopping service. Please check your network connection.`);
        }
        // Catch any other unexpected errors
        console.error(`[${requestId}] An unexpected error occurred in searchShoppingDeals:`, error);
        throw new Error("Failed to fetch shopping results due to an unexpected error.");
    }
}


/**
 * Uses Gemini to structure raw shopping data into the app's Product format
 * and generate helpful insights.
 */
async function structureShoppingData(shoppingResults: any[], query: string, requestId: string): Promise<{ products: Product[], insights: string[] }> {
    if (shoppingResults.length === 0) {
        console.log(`[${requestId}] structureShoppingData: No shopping results to process.`);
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
  
  console.log(`[${requestId}] structureShoppingData: Sending ${shoppingResults.length} results for structuring.`);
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
  }, requestId);

  console.log(`[${requestId}] structureShoppingData: Successfully structured data.`);
  return response;
}

export const fetchProductDeals = async (
    query: string, 
    signal: AbortSignal | undefined, 
    onStatusUpdate: (message: string) => void,
    requestId: string // New parameter for logging
): Promise<AssistantResponse> => {
  // Step 1: Have conversation with user to form a meaningful search
  onStatusUpdate('Analyzing your request...');
  console.log(`[${requestId}] fetchProductDeals: Starting analysis for query.`);
  const analysis = await analyzeQuery(query, requestId);

  if (analysis.status === 'more_info_needed') {
    console.log(`[${requestId}] fetchProductDeals: Analysis requires more info.`);
    return { followUpQuestion: analysis.question };
  }

  if (analysis.status === 'ready' && analysis.product && analysis.locationName && analysis.gl) {
    // Step 2: Search using our secure backend proxy
    onStatusUpdate(`Searching for deals on "${analysis.product}" in ${analysis.locationName}...`);
    console.log(`[${requestId}] fetchProductDeals: Analysis ready. Starting shopping search.`);
    const shoppingResults = await searchShoppingDeals(analysis.product, analysis.locationName, analysis.gl, requestId, signal);

    // Step 3: Use Gemini to clean and structure the data
    onStatusUpdate('Found deals! Organizing them for you...');
    console.log(`[${requestId}] fetchProductDeals: Search complete. Structuring ${shoppingResults.length} results.`);
    const { products, insights } = await structureShoppingData(shoppingResults, analysis.product, requestId);
    console.log(`[${requestId}] fetchProductDeals: Structuring complete. Returning results.`);
    return { products, insights };
  }

  // Fallback if analysis is inconclusive
  console.warn(`[${requestId}] fetchProductDeals: Analysis fallback triggered. Status was ${analysis.status}.`);
  return { followUpQuestion: "I'm not sure what to search for. Could you be more specific?" };
};
