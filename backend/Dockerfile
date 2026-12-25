# Define the bse image
FROM node:20-alpine
# define the working directory
WORKDIR /app
# copypackage.json and package-locak.json in the working directory
COPY package*.json ./
# install dependencies
RUN npm ci --omit=dev
# copy the rest of the application code
COPY . .
# expose the port on which the application will run 
EXPOSE 3000
# define the command to run the application 
CMD ["npm","start"]
