pipeline{
    agent any

    environment{
        PATH = "/opt/homebrew/bin:/usr/local/bin:${env.PATH}"
    }

    stages{
        stage("cheeckout"){
            steps{
                checkout scm
            }
        }

        // now we have to build the frontend docker image
        stage("Build Frontend Image"){
            steps{
                sh 'docker build -t helpdesk-frontend:1.0 ./frontend'
            }
        }

        stage("Build Backend Image"){
            steps{
                sh "docker build -t helpdesk-backend:1.0 ./backend"
            }
        }

        stage("login into Amazon ECR"){
            steps{
                withCredentials(
                    [usernamePassword(
                        credentialsId:"three-tier-aws-ecr-credentials",
                        usernameVariable:"AWS_ACCESS_KEY_ID",
                        passwordVariable:"AWS_SECRET_ACCESS_KEY"
                    )]
                ){
                    sh '''
                        aws ecr get-login-password --region ap-south-1 | docker login --username AWS --password-stdin "$(aws sts get-caller-identity --query Account --output text).dkr.ecr.ap-south-1.amazonaws.com"
                    '''
                }
            }
        }

        stage("Tag Docker Image"){
            steps{
                withCredentials(
                    [usernamePassword(
                        credentialsId:"three-tier-aws-ecr-credentials",
                        usernameVariable:"AWS_ACCESS_KEY_ID",
                        passwordVariable:"AWS_SECRET_ACCESS_KEY"
                    )]){
                sh '''
                    docker tag helpdesk-frontend:1.0 "$(aws sts get-caller-identity --query Account --output text).dkr.ecr.ap-south-1.amazonaws.com/helpdesk-frontend:1.0"
                    docker tag helpdesk-backend:1.0 "$(aws sts get-caller-identity --query Account --output text).dkr.ecr.ap-south-1.amazonaws.com/helpdesk-backend:1.0"
                '''
                }
            }
        }

        stage("Push Image to ECR"){
            steps{
                withCredentials(
                    [usernamePassword(
                        credentialsId:"three-tier-aws-ecr-credentials",
                        usernameVariable:"AWS_ACCESS_KEY_ID",
                        passwordVariable:"AWS_SECRET_ACCESS_KEY"
                    )]){ 
                sh '''
                    docker push "$(aws sts get-caller-identity --query Account --output text).dkr.ecr.ap-south-1.amazonaws.com/helpdesk-frontend:1.0"
                    docker push "$(aws sts get-caller-identity --query Account --output text).dkr.ecr.ap-south-1.amazonaws.com/helpdesk-backend:1.0"
                '''
                }
            }
        }
    }
}